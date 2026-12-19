#!/usr/bin/env python3
"""Run an opt-in native handoff smoke test from the tabs-app directory on Linux.

    bun -e 'import { LINUX_RUNTIME } from "./apps/server/src/computerUse/linuxRuntime.ts"; process.stdout.write(LINUX_RUNTIME)' \
        | /usr/bin/python3 apps/server/scripts/fixtures/linuxNativeHandoff.py x11

Use "wayland" for Weston or "sway" for Sway with a ScreenCast portal.
Use "wayland-desktop" inside an existing graphical Wayland session with its
session D-Bus to test window selection, scoped input, and capability reporting.
All modes need PyGObject, GTK 3 and AT-SPI typelibs, at-spi2-core,
dbus-run-session and dbus-update-activation-environment.
X11 uses xvfb-run (Xvfb and xauth), Openbox, xdotool and xcompmgr. Wayland
uses Weston with kiosk-shell, or Sway, PipeWire, xdg-desktop-portal-wlr,
xdg-desktop-portal, gdbus and fusermount3. The portal check uses D-Bus introspection.
The X11 run expands a report past the default observation limit, checks capture
around a protected field and clicks a visible button after 1,420 sibling rows.
Use "x11-editors" with Mousepad and FeatherPad installed to verify Unicode edits,
saved bytes and one-time selection reviews with and without keyboard focus.
In a disposable Xorg session with two 1024x768 dummy outputs named DUMMY0 and DUMMY1,
set TABS_QA_X11_MONITORS=1 and run --session x11 under dbus-run-session with xrandr
and libXrandr installed.

For a manual monitor move, replace x11 in the pipeline above with x11-monitors.
Run from a terminal in a disposable graphical X11 session with an EWMH window
manager, its session D-Bus, xdotool, xrandr and libXrandr. Configure two active
monitors at different scales before running if testing mixed scale. Follow the
prompt to move the fixture by its title bar. The script reads RandR geometry
and checks the stale window guard and fresh semantic input after the move.
Record the desktop's configured scales alongside the report since X11
snapshots expose a RandR layout fingerprint, without a per-window scale field.
"""

from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import time


REPORT_ROWS = 1420


def wait_for(description, probe, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = probe()
        if value:
            return value
        time.sleep(0.05)
    raise RuntimeError(f"Timed out waiting for {description}")


def randr_monitors(output):
    monitors = {}
    for line in output.splitlines()[1:]:
        match = re.fullmatch(r"\s*\d+:\s+(\S+)\s+(\d+)/(\d+)x(\d+)/(\d+)([+-]\d+)([+-]\d+)(?:\s+.*)?",
                             line.replace("+-", "-"))
        if not match:
            raise RuntimeError(f"Could not parse active RandR monitor: {line}")
        width, mm_width, height, mm_height, x, y = map(int, match.groups()[1:])
        monitors[match[1].lstrip("+*")] = dict(x=x, y=y, width=width, height=height,
                                               mm_width=mm_width, mm_height=mm_height)
    return monitors


def monitor_containing(monitors, frame):
    matches = [name for name, monitor in monitors.items()
               if monitor["x"] <= frame["x"] and monitor["y"] <= frame["y"]
               and frame["x"] + frame["width"] <= monitor["x"] + monitor["width"]
               and frame["y"] + frame["height"] <= monitor["y"] + monitor["height"]]
    return matches[0] if len(matches) == 1 else None


def gtk_target(state_path):
    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk, GLib, Gtk

    counts = {"Alpha": 0, "Beta": 0}
    windows = {}
    covering = {}
    protected_entries = {}
    expanded = {}
    overflow = state_path.with_name("more-rows")
    reviewed = []
    cover_path = state_path.with_name("cover")
    protected_path = state_path.with_name("protected")
    edit_path = state_path.with_name("edit")
    selection_path = state_path.with_name("selection")
    section_path = state_path.with_name("section")
    report = {}
    last_edit = ""
    last_selection = ""
    covers_clicked = 0
    shortcuts = []

    def record(*_args):
        state = {name: {"active": win.is_active(), "clicks": counts[name]}
                 for name, win in windows.items()}
        state["cover_clicks"] = covers_clicked
        if reviewed:
            state["reviewed"] = reviewed
        if shortcuts:
            state["shortcuts"] = shortcuts
        state["covered"] = [name for name, widget in covering.items() if widget.get_visible()]
        state["protected"] = [name for name, entry in protected_entries.items() if entry.get_parent()]
        if report:
            state["report"] = {"text": report["entry"].get_text(),
                               "selection": report["entry"].get_selection_bounds(),
                               "caret": report["entry"].get_position(),
                               "section": report["controls"].get_accessible().get_name(),
                               "headers": report["toggle"].get_active()}
        temp = state_path.with_suffix(".tmp")
        temp.write_text(json.dumps(state))
        temp.replace(state_path)

    def review(_button, name):
        reviewed.append(name)
        record()

    def clicked(_button, name):
        counts[name] += 1
        if (state_path.parent / "expand").exists() and name not in expanded:
            scroll = Gtk.ScrolledWindow()
            expanded[name] = rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
            scroll.add(rows)
            for i in range(REPORT_ROWS):
                rows.add(Gtk.Label(label=f"Team expense {i}"))
            rows.add(Gtk.Label(label="Report ready"))
            button = Gtk.Button(label="Review expenses")
            button.connect("clicked", review, name)
            rows.add(button)
            windows[name].get_child().add_overlay(scroll)
            scroll.show_all()
        record()

    def clicked_cover(_button):
        nonlocal covers_clicked
        covers_clicked += 1
        record()

    def shortcut(_window, event, name):
        if not (state_path.parent / "test-shortcuts").exists():
            return False
        symbol = Gdk.keyval_name(event.keyval)
        ctrl = bool(event.state & Gdk.ModifierType.CONTROL_MASK)
        if (symbol, ctrl) not in (("Return", False), ("k", True), ("F5", False), ("equal", True)):
            return False
        shortcuts.append([name, symbol])
        record()
        return True

    def update_overlays():
        nonlocal last_edit, last_selection
        def requested_window(path):
            try:
                return path.read_text()
            except FileNotFoundError:
                return ""

        covered = requested_window(cover_path)
        protected = requested_window(protected_path)
        changed = False
        for name, rows in expanded.items():
            if overflow.exists():
                for i in range(100):
                    rows.add(Gtk.Label(label=f"Late expense {i}"))
                rows.show_all()
                overflow.unlink()
            if windows[name].is_active():
                # Replace the old form before the foreground trial. No
                # underlying control should share the review button's point.
                scroll = rows.get_parent().get_parent()
                if scroll.get_parent() != windows[name]:
                    overlay = scroll.get_parent()
                    overlay.remove(scroll)
                    windows[name].remove(overlay)
                    windows[name].add(scroll)
                    scroll.show_all()
                    changed = True
                adjustment = scroll.get_vadjustment()
                adjustment.set_value(adjustment.get_upper() - adjustment.get_page_size())
        edit = requested_window(edit_path)
        if edit and edit != last_edit:
            last_edit = edit
            target, revision = edit.split(":")
            if not report:
                controls = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
                controls.set_valign(Gtk.Align.END)
                controls.get_accessible().set_name("Report A")
                entry = Gtk.Entry()
                entry.get_accessible().set_name("Report title")
                entry.connect("changed", record)
                toggle = Gtk.CheckButton(label="Include headers")
                toggle.connect("toggled", record)
                report.update(entry=entry, toggle=toggle, controls=controls)
                controls.add(entry)
                controls.add(toggle)
                windows[target].get_child().add_overlay(controls)
                controls.show_all()
            report["entry"].set_text("x" * 120 + revision)
            changed = True
        selection = requested_window(selection_path)
        if selection and selection != last_selection and report:
            last_selection = selection
            report["entry"].select_region(*json.loads(selection))
            changed = True
        section = requested_window(section_path)
        if section and report and section != report["controls"].get_accessible().get_name():
            report["controls"].get_accessible().set_name(section)
            changed = True
        for name, widget in covering.items():
            if widget.get_visible() != (name == covered):
                widget.set_visible(name == covered)
                changed = True
        for name, entry in protected_entries.items():
            parent = entry.get_parent()
            if name == protected and parent is None:
                if name in expanded:
                    # Check a field deep in the list during capture, then
                    # put it on screen for the pointer guard after review.
                    expanded[name].add(entry)
                    if name not in reviewed:
                        expanded[name].reorder_child(entry, REPORT_ROWS // 2)
                else:
                    windows[name].get_child().add_overlay(entry)
                entry.show()
                changed = True
            elif name != protected and parent is not None:
                parent.remove(entry)
                changed = True
        if changed:
            record()
        return True

    for name, x in [("Alpha", 80), ("Beta", 520)]:
        window = Gtk.Window(title="Tabs native handoff fixture")
        windows[name] = window
        window.set_default_size(320, 160)
        window.move(x, 130)
        button = Gtk.Button(label=f"Activate {name}")
        button.connect("clicked", clicked, name)
        overlay = Gtk.Overlay()
        overlay.add(button)
        covering[name] = cover = Gtk.Button(label="Cover selected control")
        cover.connect("clicked", clicked_cover)
        cover.set_no_show_all(True)
        overlay.add_overlay(cover)
        protected_entries[name] = entry = Gtk.Entry()
        entry.set_visibility(False)
        entry.set_halign(Gtk.Align.CENTER)
        entry.set_valign(Gtk.Align.END)
        entry.set_text("fixture-only-password")
        entry.get_accessible().set_name("Fixture password field")
        window.add(overlay)
        window.connect("key-press-event", shortcut, name)
        window.connect("notify::is-active", record)
        window.show_all()
    record()
    GLib.timeout_add(30, update_overlays)
    Gtk.main()


def check_large_report(directory, invoke, state, name, request, command):
    before = state()
    (directory / "expand").touch()
    read = dict(app=request["app"], native={"foreground": False}, controlFile=request["controlFile"])
    action = dict(read, native=request["native"], maxNodes=400,
                  target=dict(kind="element", index=request["elementIndex"]))
    click = invoke("click", **action, foreground=False, button="left", clickCount=1, measure="expand report")
    assert click["action"]["delivery"] == "background"
    wait_for("expanded GTK report", lambda: state()[name]["clicks"] == before[name]["clicks"] + 1)
    limited = invoke("snapshot", **read, maxNodes=400, measure="limited report")["snapshot"]
    assert limited["truncated"] and limited["elementCount"] == 400
    assert "Team expense 0" in limited["treeText"] and "Report ready" not in limited["treeText"]
    full = invoke("snapshot", **read, maxNodes=1500, measure="full report")["snapshot"]
    assert not full["truncated"] and full["window"]["key"] == request["app"]["id"]
    ready, = [row for row in full["treeText"].splitlines() if '"Report ready"' in row]
    ready_index = int(ready.split()[0])
    assert ready_index > REPORT_ROWS and full["treeText"].count('"Team expense ') == REPORT_ROWS

    path = directory / "report.png"
    frame = full["window"]["frame"]
    native = dict(foreground=False, frame=frame, display=full["display"], title=full["window"]["title"])
    capture = dict(read, path=str(path), native=native)

    def capture_report(measure):
        invoke("screenshot", **capture, measure=measure)
        png = path.read_bytes()
        assert png[:8] == b"\x89PNG\r\n\x1a\n"
        assert struct.unpack(">II", png[16:24]) == (frame["width"], frame["height"])
        path.unlink()

    capture_report("large report capture")
    marker = directory / "protected"
    marker.write_text(name)
    wait_for("protected report field", lambda: name in state()["protected"])
    protected = invoke("snapshot", **read, maxNodes=1500)["snapshot"]
    line, = [row for row in protected["treeText"].splitlines() if "passwordtext (secure)" in row]
    position = int(line.split()[0])
    assert 700 < position < protected["elementCount"] - 700
    assert not protected["truncated"]
    assert all(secret not in json.dumps(protected) for secret in ("Fixture password field", "fixture-only-password"))
    invoke("screenshot", **capture, expected_error="sensitive_field", measure="refused deep protected field")
    assert not path.exists()
    marker.unlink()
    wait_for("protected report field to close", lambda: not state()["protected"])
    capture_report("large report capture restored")
    assert state() == dict(before, **{name: dict(before[name], clicks=before[name]["clicks"] + 1)})
    invoke("focusApp", **dict(read, native=dict(native, foreground=True)))
    wait_for("focused report", lambda: state()[name]["active"])

    def visible_control(match):
        current = invoke("snapshot", **read, maxNodes=1500)["snapshot"]
        line, = [row for row in current["treeText"].splitlines() if match in row]
        index = int(line.split()[0])
        assert index > REPORT_ROWS and current["treeText"].count('"Team expense ') == REPORT_ROWS
        assert current["window"]["frame"] == frame and not current["truncated"]
        token = current["elements"][index - 1]
        rect = json.loads(token)[4]
        if (rect and rect["width"] > 0 and rect["height"] > 0 and
                all(frame[p] <= rect[p] and rect[p] + rect[s] <= frame[p] + frame[s]
                    for p, s in (("x", "width"), ("y", "height")))):
            return index, token, rect

    index, token, _ = wait_for("visible expense review button", lambda: visible_control('"Review expenses"'))
    target = dict(read, native=dict(native, foreground=True, elements={index: token}), maxNodes=1500,
                  target=dict(kind="element", index=index), foreground=True, button="left", clickCount=1)
    previous = state()
    result = invoke("click", **target, measure="large report foreground click")
    assert result["action"]["delivery"] == "foreground"
    wait_for("review callback", lambda: state().get("reviewed"))
    assert state() == dict(previous, reviewed=[name])
    marker.write_text(name)
    wait_for("protected field after review", lambda: name in state()["protected"])
    _, _, entry = wait_for("visible protected field", lambda: visible_control("passwordtext (secure)"))
    point = dict(kind="point", x=entry["x"] + entry["width"] // 2 - frame["x"],
                 y=entry["y"] + entry["height"] // 2 - frame["y"])
    location = command("xdotool", "getmouselocation")
    invoke("click", **dict(target, target=point, native=dict(native, foreground=True)),
           expected_error="sensitive_field", measure="refused scrolled protected point")
    assert command("xdotool", "getmouselocation") == location
    marker.unlink()
    wait_for("review field to close", lambda: not state()["protected"])
    assert state() == dict(previous, reviewed=[name])
    # The clicked button still has keyboard focus. New rows now prevent a
    # complete check of the rest of the tree, even at the largest page size.
    (directory / "test-shortcuts").touch()
    overflow = directory / "more-rows"
    overflow.touch()
    wait_for("new expense rows", lambda: not overflow.exists())
    partial = invoke("snapshot", **read, maxNodes=1500)["snapshot"]
    assert partial["truncated"] and partial["focusedElementIndex"] == index
    assert "Late expense 0" in partial["treeText"]
    keyboard = dict(native, foreground=True, focused=partial["elements"][index - 1])
    invoke("key", **dict(read, native=keyboard), maxNodes=1500, foreground=True,
           key=dict(name="f5", label="F5", modifiers=[]),
           expected_error="focus_unconfirmed", measure="refused incomplete keyboard focus")
    assert state() == dict(previous, reviewed=[name])
    return dict(limited=limited["elementCount"], elements=full["elementCount"], readyIndex=ready_index,
                protectedIndex=position, backgroundClicks=1, protectedCaptureRefused=True, captureRestored=True,
                reviewIndex=index, foregroundClicks=1, protectedPointRefused=True, partialKeyRefused=True)


def check_editor(directory, start, invoke, command, editor, flag):
    # The two real editors use different text offsets. Confirm the file on
    # disk independently of the accessibility bridge that reported the edit.
    def open_file(group, content):
        path = directory / editor / group / "Draft.md"
        path.parent.mkdir(parents=True)
        path.write_bytes(content.encode("utf-8"))
        process = start(editor, flag, str(path))

        def find_window():
            assert process.poll() is None, f"{editor} exited"
            windows = [win for win in invoke("listWindows")["windows"]
                       if win["pid"] == process.pid and "Draft.md" in win["title"]]
            return windows[0] if len(windows) == 1 else None

        return path, wait_for(editor + " window", find_window)

    original = "Team budget: draft\n" + "Cost centre 42\n" * 8 + "東京 📊\n"
    untouched = "Leave this other file alone.\n"
    selected, window = open_file("Selected", original)
    sibling, other = open_file("Sibling", untouched)
    assert window["id"] != other["id"]
    control = directory / (editor + ".active")
    control.touch()
    request = dict(app={"kind": "window", "id": window["id"]}, maxNodes=600, controlFile=str(control))

    def observe():
        return invoke("snapshot", **request, native={"foreground": False})["snapshot"]

    def target(view, pattern):
        rows = [line for line in view["treeText"].splitlines() if re.search(pattern, line)]
        assert len(rows) == 1, (pattern, rows)
        return int(rows[0].split()[0])

    def guard(view, index, keyboard=False, owner=window):
        assert view["window"]["key"] == owner["id"] and not view["truncated"]
        token = view["elements"][index - 1]
        assert token
        native = dict(foreground=keyboard, display=view["display"], frame=view["window"]["frame"],
                      title=view["window"]["title"])
        if keyboard:
            assert view["focusedElementIndex"] == index
            native["focused"] = token
        else:
            native["elements"] = {index: token}
        return native

    def active():
        return command("xdotool", "getactivewindow")

    other_view = invoke("snapshot", app={"kind": "window", "id": other["id"]},
                        native={"foreground": False}, maxNodes=600)["snapshot"]
    other_xid = other_view["display"].split(":")[0]
    wait_for("sibling focus", lambda: active() == other_xid)
    def is_frontmost():
        return invoke("windowFrame", app=request["app"], native={"foreground": False})["frontmost"]

    assert is_frontmost() is False and active() == other_xid
    view = observe()
    index = target(view, r'text value="Team budget: draft .*\(editable\)')
    assert "東京" not in view["treeText"]
    read = invoke("readText", **request, native=guard(view, index), elementIndex=index,
                  measure=editor + " read full draft")
    assert read["fieldText"] == {"value": original} and "snapshot" not in read
    assert active() == other_xid
    prefix = "Résumé · 東京 📊\n"
    result = invoke("type", **request, native=guard(view, index), elementIndex=index,
                    text=prefix, measure=editor + " background insert")
    assert result["action"]["verification"]["state"] == "verified"
    assert result["action"]["delivery"] == "background" and active() == other_xid
    view = result["snapshot"]
    button = target(view, r'(?:push)?button "Save"$')
    saved = invoke("click", **request, native=guard(view, button), foreground=False,
                   target={"kind": "element", "index": button}, button="left", clickCount=1,
                   measure=editor + " background save")
    assert saved["action"]["delivery"] == "background"
    wait_for("background bytes", lambda: selected.read_bytes() == (prefix + original).encode("utf-8"))
    assert active() == other_xid and sibling.read_bytes() == untouched.encode("utf-8")

    # Only this fixture's chosen window receives keyboard input in the private X server.
    invoke("focusApp", app=request["app"])
    selected_xid = view["display"].split(":")[0]
    wait_for("chosen editor focus", lambda: active() == selected_xid)
    assert is_frontmost() is True and active() == selected_xid
    view = wait_for("editor caret", lambda: (v if (v := observe())["focusedElementIndex"] else None))
    index = target(view, r'text value="Résumé .*\(editable\).*\(focused\)')

    def shortcut(view, name):
        key = dict(name=name, label="control+" + name, modifiers=["control"], insertsText=False)
        result = invoke("key", **request, native=guard(view, index, keyboard=True),
                        foreground=True, key=key, measure=editor + " " + key["label"])
        assert result["action"]["delivery"] == "foreground"
        return result["snapshot"]

    # The approved editor has a UTF-16 surrogate pair at the end of its
    # first line. Both bridges must return the same exact selected range.
    command("xdotool", "key", "ctrl+Home", "shift+End")
    view = wait_for("selected editor line", lambda: (v if "(text selected)" in (v := observe())["treeText"] else None))
    focused = guard(view, index)
    assert view["focusedElementIndex"] == index
    focused["focused"] = focused["elements"][index]
    first_line = prefix.rstrip("\n")
    read = invoke("readText", **request, native=focused, elementIndex=index, selectionOnly=True,
                  measure=editor + " focused selection")
    assert read["fieldText"]["selection"] == {"start": 0, "end": len(first_line.encode("utf-16-le")) // 2}
    assert read["fieldText"]["selectedText"] == first_line and "value" not in read["fieldText"]
    assert read["fieldText"]["fieldLength"] == len((prefix + original).encode("utf-16-le")) // 2
    assert "snapshot" not in read
    assert active() == selected_xid
    view = shortcut(view, "end")
    invoke("readText", **request, native=focused, elementIndex=index, selectionOnly=True,
           expected_error="stale_observation")
    suffix = "Approved 💡\n"
    field = guard(view, index, keyboard=True)
    field["foreground"] = False
    result = invoke("type", **request, native=field, text=suffix, measure=editor + " focused insert after emoji")
    assert result["action"]["verification"]["state"] == "verified"
    assert result["action"]["delivery"] == "background"
    shortcut(result["snapshot"], "s")
    expected = (prefix + original + suffix).encode("utf-8")
    wait_for("foreground bytes", lambda: selected.read_bytes() == expected)
    view = observe()
    read = invoke("readText", **request, native=guard(view, index), elementIndex=index,
                  measure=editor + " read saved draft")
    assert read["fieldText"]["value"].encode("utf-8") == expected
    assert sibling.read_bytes() == untouched.encode("utf-8") and active() == selected_xid
    # A short selection in a large file must be usable without granting a
    # larger whole-field read. These editors disagree on native offset units.
    opening = "Private line 💡 東京\n" * 2000
    excerpt = "Reviewed 🟠 結果"
    document = opening + excerpt + "\nPrivate end"
    source, large = open_file("Long", document)
    large_request = dict(request, app=dict(kind="window", id=large["id"]))

    def long_view():
        return invoke("snapshot", **large_request, native={"foreground": False})["snapshot"]

    invoke("focusApp", app=large_request["app"])
    large_xid = long_view()["display"].split(":")[0]
    wait_for("long editor focus", lambda: active() == large_xid)
    command("xdotool", "key", "ctrl+End", "Up", "Home", "shift+End")
    view = wait_for("long selection", lambda: (v if "(text selected)" in (v := long_view())["treeText"] else None))
    index = view["focusedElementIndex"]
    assert index and "Reviewed" not in view["treeText"]
    def focused_selection():
        return invoke("snapshot", **large_request, native={"foreground": False, "selectionScope": "focused"})["snapshot"]

    probe = focused_selection()
    assert probe["selectionElementIndex"] == probe["focusedElementIndex"] == index
    assert not re.search("value=|Private|Reviewed|結果", probe["treeText"])
    tokens = [token for token in probe["elements"] if token]
    assert len(tokens) == 1 and re.fullmatch("[0-9a-f]{64}", tokens[0])
    focused = guard(probe, index, owner=large)
    focused["selectionScope"] = "focused"
    focused["focused"] = focused["elements"][index]
    read = invoke("readText", **large_request, native=focused, elementIndex=index, selectionOnly=True,
                  measure=editor + " long document selection")
    start_unit = len(opening.encode("utf-16-le")) // 2
    field_units = len(document.encode("utf-16-le")) // 2
    assert read["fieldText"] == {"selectedText": excerpt, "fieldLength": field_units, "selection": {
        "start": start_unit, "end": start_unit + len(excerpt.encode("utf-16-le")) // 2}}
    assert "Private" not in json.dumps(read)
    invoke("readText", **large_request, native=guard(view, index, owner=large), elementIndex=index,
           expected_error="unsupported_capability")

    # A real picker takes focus away from the editor. Only its one-time
    # review may recover a persistent selection without a focused control.
    def review_selection(position):
        def settled_selection():
            # The toolkit's focus notification can trail the X11 active window.
            view = invoke("snapshot", **large_request, native={"foreground": False, "selectionScope": "review"},
                          measure=editor + " " + position + " discovery")["snapshot"]
            if (view["focusedElementIndex"] is None) == (position == "background"):
                return view
        discovery = wait_for(editor + " " + position + " focus", settled_selection)
        selected_index = discovery["selectionElementIndex"]
        assert selected_index and not discovery["truncated"]
        tokens = [token for token in discovery["elements"] if token]
        assert len(tokens) == 1 and re.fullmatch("[0-9a-f]{64}", tokens[0])
        assert not re.search("value=|Private|Reviewed|結果", discovery["treeText"])
        protection = guard(discovery, selected_index, owner=large)
        protection["selectionScope"] = "review"
        if discovery["focusedElementIndex"] is not None:
            assert discovery["focusedElementIndex"] == selected_index
            protection["focused"] = tokens[0]
        result = invoke("readText", **large_request, native=protection, elementIndex=selected_index,
                        selectionOnly=True, measure=editor + " " + position + " review")
        assert result["fieldText"] == read["fieldText"] and "snapshot" not in result
        assert "Private" not in json.dumps(result)
        return selected_index, protection

    review_selection("foreground")
    assert active() == large_xid
    invoke("focusApp", app={"kind": "window", "id": other["id"]})
    wait_for("sibling regained focus", lambda: active() == other_xid)
    reviewed_index, reviewed_guard = review_selection("background")
    assert active() == other_xid and "focused" not in reviewed_guard
    blurred = focused_selection()
    assert blurred["selectionElementIndex"] is None and not any(blurred["elements"])
    assert not re.search("value=|Private|Reviewed|結果", blurred["treeText"])
    invoke("readText", **large_request, native=focused, elementIndex=index, selectionOnly=True,
           expected_error="stale_observation")
    invoke("focusApp", app=large_request["app"])
    wait_for("long editor regained focus", lambda: active() == large_xid)
    wait_for("long editor caret", lambda: long_view()["focusedElementIndex"] == index)
    command("xdotool", "key", "ctrl+Home", "shift+End")
    invoke("readText", **large_request, native=reviewed_guard, elementIndex=reviewed_index,
           selectionOnly=True, expected_error="stale_observation")
    invoke("readText", **large_request, native=focused, elementIndex=index, selectionOnly=True,
           expected_error="stale_observation")
    command("xdotool", "key", "ctrl+a")
    over = invoke("snapshot", **large_request, native={"foreground": False, "selectionScope": "review"})["snapshot"]
    assert over["selectionElementIndex"] == index and "Private" not in over["treeText"]
    over_guard = guard(over, index, owner=large)
    over_guard["selectionScope"] = "review"
    over_guard["focused"] = over_guard["elements"][index]
    refusal = invoke("readText", **large_request, native=over_guard, elementIndex=index,
                     selectionOnly=True, expected_error="selection_too_long")
    assert "fieldText" not in refusal and "Private" not in json.dumps(refusal)
    assert source.read_bytes() == document.encode("utf-8") and active() == large_xid
    assert selected.read_bytes() == expected and sibling.read_bytes() == untouched.encode("utf-8")
    return dict(editor=editor, exactBytes=len(expected), backgroundFocusPreserved=True, siblingUnchanged=True,
                exactSelection=True, staleSelectionRefused=True, longDocumentUnits=field_units,
                nativeExcerptOnly=True, privateFocusedDiscovery=True, wholeLargeFieldRefused=True, backgroundReview=True,
                focusedReadAfterBlurRefused=True, staleReviewRefused=True, oversizedPreviewRefused=True)


def run_session(backend, source, directory, stack):
    manual_monitors = backend == "x11-monitors"
    existing_session = backend in ("wayland-desktop", "x11-monitors")
    session = "x11" if backend.startswith("x11") else "wayland"
    env = dict(os.environ, XDG_SESSION_TYPE=session, GDK_BACKEND=session, NO_AT_BRIDGE="0")
    if not existing_session:
        env.pop("AT_SPI_BUS_ADDRESS", None)
        env["XDG_CONFIG_HOME"] = str(directory)
    if backend != "wayland-desktop":
        env.pop("WAYLAND_DISPLAY", None)
        env.pop("WAYLAND_SOCKET", None)
    env.pop("GTK_MODULES", None)

    def start(*args):
        log = stack.enter_context((directory / (Path(args[0]).name + ".log")).open("a+"))
        process = subprocess.Popen(args, env=env, stdout=log, stderr=log)

        def cleanup():
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()

        stack.callback(cleanup)
        return process

    def command(*args):
        return subprocess.check_output(args, env=env, text=True, timeout=5).strip()

    measurements = {}
    portal_started_by_probe = None

    def invoke(op, *, expected_error=None, measure=None, runtime_source=source, allow_moving=False, **fields):
        started = time.monotonic()
        proc = subprocess.run([sys.executable, "-"], input=runtime_source, text=True, check=True,
                              env=dict(env, COMPUTER_USE_REQUEST=json.dumps(dict(op=op, **fields))),
                              capture_output=True, timeout=25)
        result = json.loads(proc.stdout)
        if allow_moving and not result["ok"] and result["code"] == "stale_observation":
            return result
        if expected_error:
            assert not result["ok"] and result["code"] == expected_error, result
        else:
            assert result["ok"], result
        if measure:
            measurements[measure] = round(1000 * (time.monotonic() - started))
        return result

    if manual_monitors:
        monitors = randr_monitors(command("xrandr", "--listactivemonitors"))
        assert len(monitors) >= 2, "Configure at least two active RandR monitors for the manual move."
    elif session == "x11":
        start("openbox")
        start("xcompmgr")
    elif not existing_session:
        env.pop("DISPLAY", None)
        env["XDG_RUNTIME_DIR"] = str(directory)
        if backend == "sway":
            env.update(XDG_CURRENT_DESKTOP="sway", WLR_BACKENDS="headless",
                       WLR_HEADLESS_OUTPUTS="1", WLR_RENDERER="pixman", WLR_LIBINPUT_NO_DEVICES="1")
            config = directory / "sway.conf"
            config.write_text("xwayland disable\noutput * mode 1024x768\n")
            start("sway", "--config", str(config))
            socket = wait_for("Sway socket", lambda: next(
                (path for path in directory.glob("wayland-*") if path.is_socket()), None))
            env["WAYLAND_DISPLAY"] = socket.name
        else:
            env["WAYLAND_DISPLAY"] = "wayland-tabs-smoke"
            start("weston", "--backend=headless", "--shell=kiosk-shell.so", "--no-config",
                  "--idle-time=0", f"--socket={env['WAYLAND_DISPLAY']}")
            wait_for("Weston socket", (directory / env["WAYLAND_DISPLAY"]).exists)
    if not existing_session:
        command("dbus-update-activation-environment", "XDG_SESSION_TYPE",
                *[key for key in ("DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR",
                                  "XDG_CURRENT_DESKTOP", "XDG_CONFIG_HOME") if key in env])
    if backend == "sway":
        portal_config = directory / "xdg-desktop-portal"
        portal_config.mkdir()
        (portal_config / "portals.conf").write_text(
            "[preferred]\ndefault=none\norg.freedesktop.impl.portal.ScreenCast=wlr\n")
        start("pipewire")
        wait_for("PipeWire socket", (directory / "pipewire-0").is_socket)
        portal_owner = ("gdbus", "call", "--session", "--dest", "org.freedesktop.DBus",
                        "--object-path", "/org/freedesktop/DBus", "--method",
                        "org.freedesktop.DBus.NameHasOwner", "org.freedesktop.portal.Desktop")
        assert command(*portal_owner) == "(false,)", "The fixture requires a cold desktop portal."
        cold_caps = invoke("permissions", measure="cold portal probe")["permissions"]["capabilities"]
        assert "Advertised portals: ScreenCast." in cold_caps["details"], cold_caps
        assert not cold_caps["foregroundInput"] and not cold_caps["windowCapture"], cold_caps
        portal_started_by_probe = command(*portal_owner) == "(true,)"
        assert portal_started_by_probe, "Tabs did not activate the ScreenCast portal."

    if backend == "x11-editors":
        env.update(HOME=str(directory), XDG_CACHE_HOME=str(directory / "cache"),
                   XDG_DATA_HOME=str(directory / "data"), QT_QPA_PLATFORM="xcb",
                   QT_LINUX_ACCESSIBILITY_ALWAYS_ON="1", QT_ACCESSIBILITY="1", LC_ALL="C.UTF-8")
        results = [check_editor(directory, start, invoke, command, editor, flag)
                   for editor, flag in (("mousepad", "--disable-server"), ("featherpad", "--standalone"))]
        print(json.dumps(dict(editors=results, elapsed_ms=measurements), indent=2))
        return

    state_path = directory / "state.json"
    target = start(sys.executable, __file__, "--gtk-target", str(state_path))
    wait_for("GTK windows", state_path.exists)
    def state():
        return json.loads(state_path.read_text())

    control = directory / "control"
    control.touch()

    def list_target_windows():
        windows = [item for item in invoke("listWindows")["windows"] if item["pid"] == target.pid]
        return windows if len(windows) == 2 else None

    windows = wait_for("both AT-SPI windows", list_target_windows)
    caps = invoke("permissions", measure="permissions")["permissions"]["capabilities"]
    assert caps["session"] == session and caps["accessibilityActions"] and caps["windowSelection"], caps
    if backend == "sway":
        assert "Advertised portals: ScreenCast." in caps["details"], caps
    assert windows[0]["title"] == windows[1]["title"] and windows[0]["id"] != windows[1]["id"], windows

    def snapshot(window, **kwargs):
        return invoke("snapshot", app={"kind": "window", "id": window["id"]},
                      native={"foreground": False}, maxNodes=40, controlFile=str(control),
                      **kwargs).get("snapshot")

    observed = {window["id"]: snapshot(window, measure=f"snapshot {index + 1}")
                for index, window in enumerate(windows)}
    by_name = {}
    for window in windows:
        observation = observed[window["id"]]
        assert observation["window"]["key"] == window["id"], observation
        for name, other in [("Alpha", "Beta"), ("Beta", "Alpha")]:
            if f"Activate {name}" in observation["treeText"]:
                assert f"Activate {other}" not in observation["treeText"], observation
                by_name[name] = window
    assert len(by_name) == 2, observed

    name = "Alpha"
    if session == "x11":
        if not manual_monitors:
            assert caps["foregroundInput"] and caps["windowCapture"], caps
        xids = {}
        for candidate, window in by_name.items():
            display = observed[window["id"]].get("display", "")
            assert display, f"AT-SPI and X11 geometry did not identify the fixture window {candidate}."
            xids[display.split(":", 1)[0]] = candidate
        if manual_monitors:
            print("Focus either fixture window by its title bar so the other can be tested in the background.", flush=True)

        def active_fixture():
            try:
                active_id = command("xdotool", "getactivewindow")
            except subprocess.CalledProcessError:
                return None
            focused = xids.get(active_id)
            return (active_id, focused) if focused and state()[focused]["active"] else None

        active, focused_name = wait_for("GTK window focus", active_fixture, timeout=30 if manual_monitors else 10)
        name = "Beta" if focused_name == "Alpha" else "Alpha"
    elif state()[name]["active"]:
        name = "Beta"
    window = by_name[name]
    other = "Beta" if name == "Alpha" else "Alpha"
    observation = observed[window["id"]]

    # Only the selected GTK window's child count fails. The layout, app,
    # sibling window and all other AT-SPI calls still use the live bus.
    assert not observation["truncated"], observation
    program, dispatcher = source.rsplit("\ntry:", 1)
    missing_branch = program + """
fixture_count = Atspi.Accessible.get_child_count
def missing_count(el):
    if native_window is not None and el == native_window:
        raise RuntimeError("Fixture timeout")
    return fixture_count(el)
Atspi.Accessible.get_child_count = missing_count
""" + "\ntry:" + dispatcher
    partial = snapshot(window, runtime_source=missing_branch, measure="detected unreadable branch")
    assert partial["truncated"] and f"Activate {name}" not in partial["treeText"], partial

    def element(observation, name):
        for line in observation["treeText"].splitlines():
            if f'"Activate {name}"' in line:
                index = int(line.split()[0])
                token = observation["elements"][index - 1]
                assert token, observation
                return index, token
        raise AssertionError(observation)

    index, token = element(observation, name)
    _, sibling_token = element(observed[by_name[other]["id"]], other)
    request = {"app": {"kind": "window", "id": window["id"]}, "controlFile": str(control)}
    status = invoke("windowFrame", **request, native={"foreground": False}, measure="read-only window focus")
    assert status["frontmost"] is (False if session == "x11" else None), status
    if session == "x11":
        assert command("xdotool", "getactivewindow") == active
    guard = {"foreground": False, "frame": observation["window"]["frame"], "elements": {index: token}}
    if session == "x11":
        guard["display"] = observation["display"]
    click = dict(request, native=guard, foreground=False, target={"kind": "element", "index": index},
                 maxNodes=40, button="left", clickCount=1)
    before = state()
    assert not before[name]["active"], before
    invoke("click", **dict(click, native=dict(guard, elements={index: sibling_token})),
           expected_error="stale_observation")
    control.unlink()
    invoke("click", **click, expected_error="user_turn")
    assert state() == before, state()
    control.touch()
    assert element(snapshot(window), name) == (index, token)
    display_checks = None
    if backend == "x11" and os.environ.get("TABS_QA_X11_MONITORS") == "1":
        monitors = command("xrandr", "--listactivemonitors")
        assert all(output in monitors for output in ("DUMMY0", "DUMMY1")), monitors
        xid, fingerprint = observation["display"].split(":", 1)
        assert fingerprint and observation["window"]["frame"]["x"] < 1024, observation
        runtime_functions, dispatcher = source.rsplit("\ntry:", 1)
        change_during_read = runtime_functions + """
fixture_node_token = node_token
def node_token(node):
    globals()["node_token"] = fixture_node_token
    subprocess.run(["xrandr", "--output", "DUMMY1", "--off"], check=True, capture_output=True, timeout=5)
    return fixture_node_token(node)
""" + "\ntry:" + dispatcher
        try:
            invoke("snapshot", **request, maxNodes=40, native={"foreground": False},
                   runtime_source=change_during_read, expected_error="stale_observation",
                   measure="refused monitor change during snapshot")
            refreshed = snapshot(window)
            assert refreshed["display"].split(":", 1)[0] == xid, refreshed
            assert refreshed["display"] != observation["display"], refreshed
            assert refreshed["window"]["frame"] == guard["frame"], refreshed
            invoke("click", **click, expected_error="stale_observation",
                   measure="refused stale monitor layout")
            assert state() == before, state()
        finally:
            command("xrandr", "--output", "DUMMY1", "--mode", "1024x768", "--pos", "1024x0")

        # The same window moves onto the second output while its sibling keeps focus.
        command("xdotool", "windowmove", "--sync", xid, "1240", "130")
        def moved_window():
            current = snapshot(window)
            return current if current["window"]["frame"]["x"] >= 1024 else None

        moved = wait_for("window on the second monitor", moved_window)
        assert moved["display"].split(":", 1)[0] == xid, moved
        invoke("click", **click, expected_error="stale_observation", measure="refused stale window move")
        assert state() == before, state()
        index, token = element(moved, name)
        guard.update(frame=moved["window"]["frame"], display=moved["display"], elements={index: token})
        click["target"] = {"kind": "element", "index": index}
        display_checks = {"windowId": xid, "duringReadLayoutRejected": True, "sameFrameLayoutRejected": True,
                          "previousFrame": observation["window"]["frame"],
                          "movedFrame": moved["window"]["frame"], "oldFrameRejected": True}
    action = invoke("click", **click, measure="background click")["action"]
    assert (action["path"], action["delivery"]) == ("accessibility", "background"), action
    wait_for("background click callback", lambda: state()[name]["clicks"] == 1)
    after = state()
    assert after == dict(before, **{name: dict(before[name], clicks=1)}), after

    physical = dict(click, foreground=True, native=dict(guard, foreground=True))
    capture_path = directory / "window.png"
    capture = dict(request, native=guard, path=str(capture_path))
    capture_size = None
    control_frame = None
    protected_capture_refused = False
    interrupted_drag = None
    if manual_monitors:
        xid, _, fingerprint = observation["display"].partition(":")
        assert fingerprint, "The runtime did not report a RandR monitor layout fingerprint."
        origin = monitor_containing(monitors, observation["window"]["frame"])
        assert origin, "The starting fixture must fit entirely on one active monitor."
        print(f'Within 60 seconds, move the fixture with "Activate {name}" fully from {origin} onto another monitor. '
              "Keep that window still once it is there.", flush=True)

        def moved_fixture():
            current = snapshot(window, allow_moving=True)
            if current is None:
                return None
            monitor = monitor_containing(monitors, current["window"]["frame"])
            if not monitor or monitor == origin:
                return None
            time.sleep(0.5)
            settled = snapshot(window, allow_moving=True)
            if settled and settled["window"]["frame"] == current["window"]["frame"]:
                return settled, monitor
            return None

        moved, destination = wait_for("the selected fixture on another monitor", moved_fixture, timeout=60)
        assert randr_monitors(command("xrandr", "--listactivemonitors")) == monitors, "RandR layout changed during the trial."
        assert moved["window"]["key"] == window["id"] and moved["display"] == observation["display"], moved
        moved_state = state()
        invoke("click", **click, expected_error="stale_observation", measure="refused stale window move")
        assert state() == moved_state, state()
        index, token = element(moved, name)
        fresh_click = dict(click, target={"kind": "element", "index": index},
                           native=dict(guard, frame=moved["window"]["frame"], elements={index: token}))
        action = invoke("click", **fresh_click, measure="click after manual monitor move")["action"]
        assert (action["path"], action["delivery"]) == ("accessibility", "background"), action
        wait_for("click on the moved fixture", lambda: state()[name]["clicks"] == 2)
        assert state() == dict(moved_state, **{name: dict(moved_state[name], clicks=2)}), state()
        display_checks = {"windowId": xid, "randrLayoutFingerprint": fingerprint,
                          "previousMonitor": origin, "monitor": destination, "monitors": monitors,
                          "previousFrame": observation["window"]["frame"], "movedFrame": moved["window"]["frame"],
                          "oldFrameRejected": True, "freshAccessibilityClick": True}
    elif backend == "x11":
        assert command("xdotool", "getactivewindow") == active
        invoke("click", **physical, expected_error="focus_changed")
        response = invoke("screenshot", **capture, measure="background capture")
        assert response["action"]["delivery"] == "background", response
        png = capture_path.read_bytes()
        assert png[:8] == b"\x89PNG\r\n\x1a\n"
        frame = guard["frame"]
        capture_size = struct.unpack(">II", png[16:24])
        assert capture_size == (frame["width"], frame["height"])
        button_path = directory / "button.png"
        button_capture = dict(capture, elementIndex=index, maxNodes=40, path=str(button_path))
        button = invoke("screenshot", **button_capture, measure="scoped button bounds")
        control_frame = button["action"]["controlFrame"]
        assert control_frame == json.loads(guard["elements"][index])[4]
        assert control_frame["width"] > 0 and control_frame["height"] > 0
        assert button_path.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
        button_path.unlink()
        stale = dict(guard, elements={index: sibling_token})
        invoke("screenshot", **dict(button_capture, native=stale), expected_error="stale_observation",
               measure="refused stale close-up")
        assert not button_path.exists()
        protected_path = directory / "protected"
        protected_path.write_text(name)
        wait_for("protected GTK field", lambda: name in state()["protected"])
        protected = snapshot(window)
        assert "passwordtext (secure)" in protected["treeText"]
        assert all(secret not in json.dumps(protected)
                   for secret in ("Fixture password field", "fixture-only-password"))
        blocked_path = directory / "protected.png"
        invoke("screenshot", **dict(capture, path=str(blocked_path)),
               expected_error="sensitive_field", measure="refused protected capture")
        protected_capture_refused = not blocked_path.exists()
        assert protected_capture_refused
        protected_path.unlink()
        wait_for("protected GTK field to close", lambda: not state()["protected"])
        capture_path.unlink()
        invoke("screenshot", **capture, measure="capture after protected field closed")
        assert capture_path.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
        command("xdotool", "windowactivate", "--sync", guard["display"].split(":", 1)[0])
        wait_for("GTK active window", lambda: state()[name]["active"])
        (directory / "cover").write_text(name)
        wait_for("same-window overlay", lambda: name in state()["covered"])
        covered_index, covered_token = element(snapshot(window), name)
        covered = dict(physical, target={"kind": "element", "index": covered_index},
                       native=dict(physical["native"], elements={covered_index: covered_token}))
        invoke("click", **covered, expected_error="target_occluded", measure="refused covered click")
        pointer_before = command("xdotool", "getmouselocation")
        invoke("scroll", **request, native=covered["native"], target=covered["target"],
               maxNodes=40, dx=0, dy=-1, foreground=True,
               expected_error="target_occluded", measure="refused covered scroll")
        invoke("drag", **request, **{"from": {"kind": "point", "x": 12, "y": 48}},
               to=covered["target"], native=covered["native"], maxNodes=40, foreground=True,
               expected_error="target_occluded", measure="refused covered drag")
        assert command("xdotool", "getmouselocation") == pointer_before
        assert state()[name]["clicks"] == 1 and state()["cover_clicks"] == 0, state()
        (directory / "cover").unlink()
        wait_for("uncovered control", lambda: not state()["covered"])
        # A visual action from a control crop must resolve the original
        # control again at dispatch, even after the image was rechecked.
        crop_point = dict(kind="point", x=control_frame["x"] - frame["x"] + 120,
                         y=control_frame["y"] - frame["y"] + 64)
        pixel_click = dict(physical, target=crop_point,
                           native=dict(physical["native"], imageElementIndex=index))
        invalid = dict(pixel_click["native"], elements={index: sibling_token})
        invoke("click", **dict(pixel_click, native=invalid), expected_error="stale_observation",
               measure="refused stale control at pixel dispatch")
        invoke("click", **dict(physical, target=crop_point), runtime_source=missing_branch,
               expected_error="target_occluded", measure="refused unverifiable overlap")
        assert state()[name]["clicks"] == 1 and state()[other]["clicks"] == 0
        assert command("xdotool", "getmouselocation") == pointer_before
        action = invoke("click", **pixel_click, measure="foreground click")["action"]
        assert (action["path"], action["delivery"]) == ("synthetic", "foreground"), action
        wait_for("foreground click callback", lambda: state()[name]["clicks"] == 2)
        assert state()[other]["clicks"] == 0, state()
        # GTK uses a child XID for keyboard focus. xdotool can exit successfully
        # with zero events if it targets only the window manager's active client.
        shortcut_flag = directory / "test-shortcuts"
        shortcut_flag.touch()
        # These checks run only in the fixture's disposable X server.
        # Holding a modifier must never turn a simple wheel tick into zoom.
        import gi
        gi.require_version("Gdk", "3.0")
        from gi.repository import Gdk
        display = Gdk.Display.open(env["DISPLAY"])
        stack.callback(display.close)
        pointer = display.get_default_seat().get_pointer()

        def input_mask():
            return display.get_default_screen().get_root_window().get_device_position(pointer)[-1]

        held_location = command("xdotool", "getmouselocation")
        current = snapshot(window)
        focused = current["focusedElementIndex"]
        assert focused, current["treeText"]
        native = dict(physical["native"], focused=current["elements"][focused - 1])
        try:
            command("xdotool", "keydown", "Control_L")
            assert input_mask() & Gdk.ModifierType.CONTROL_MASK
            invoke("scroll", **request, native=native, target={"kind": "point", "x": 44, "y": 51},
                   maxNodes=40, dx=0, dy=-1, foreground=True, expected_error="input_busy",
                   measure="refused scroll with Control down")
            invoke("key", **request, native=native, key=dict(name="return", label="Return", modifiers=[]),
                   maxNodes=40, foreground=True, expected_error="input_busy", measure="refused modified key")
            assert input_mask() & Gdk.ModifierType.CONTROL_MASK
        finally:
            command("xdotool", "keyup", "Control_L")
        try:
            command("xdotool", "mousedown", "2")
            assert input_mask() & Gdk.ModifierType.BUTTON2_MASK
            invoke("click", **physical, expected_error="input_busy", measure="refused overlapping click")
            invoke("drag", **request, **{"from": {"kind": "point", "x": 55, "y": 66}},
                   to={"kind": "point", "x": 245, "y": 138}, native=native, maxNodes=40,
                   foreground=True, expected_error="input_busy", measure="refused overlapping drag")
            assert input_mask() & Gdk.ModifierType.BUTTON2_MASK
        finally:
            command("xdotool", "mouseup", "2")
        assert command("xdotool", "getmouselocation") == held_location
        assert not state().get("shortcuts") and state()[name]["clicks"] == 2, state()
        expected_keys = []
        for key, symbol, modifiers in [("return", "Return", []), ("k", "k", ["control"]),
                                       ("f5", "F5", []), ("=", "equal", ["control"])]:
            current = snapshot(window)
            focused = current["focusedElementIndex"]
            assert focused, current["treeText"]
            native = dict(physical["native"], focused=current["elements"][focused - 1])
            chord = dict(name=key, label=symbol, modifiers=modifiers)
            result = invoke("key", **request, native=native, key=chord, maxNodes=40,
                            foreground=True, measure="key " + symbol)
            assert result["action"]["delivery"] == "foreground", result
            expected_keys.append([name, symbol])
            wait_for("GTK shortcut " + symbol, lambda: len(state().get("shortcuts", [])) >= len(expected_keys), 2)
            assert state()["shortcuts"] == expected_keys, state()
        shortcut_flag.unlink()
        assert state()[name]["clicks"] == 2 and state()[other]["clicks"] == 0, state()

        # Withdraw the same control file Tabs removes at takeover. Verify the
        # real button is up and no later movement reached the target.
        program, dispatcher = source.rsplit("\ntry:", 1)
        take_during_drag = program + """
fixture_command = xdotool
def xdotool(*args):
    fixture_command(*args)
    if args[0] == 'mousedown':
        os.unlink(native_request['controlFile'])
""" + "\ntry:" + dispatcher
        origin = {"kind": "point", "x": 55, "y": 66}
        invoke("drag", **request, **{"from": origin}, to={"kind": "point", "x": 245, "y": 138},
               native=physical["native"], maxNodes=40, foreground=True,
               runtime_source=take_during_drag, expected_error="input_unverified",
               measure="release drag at takeover")
        assert not control.exists()
        control.touch()
        location = dict(line.split("=", 1) for line in command("xdotool", "getmouselocation", "--shell").splitlines())
        assert (int(location["X"]), int(location["Y"])) == (frame["x"] + origin["x"], frame["y"] + origin["y"])
        assert not (input_mask() & Gdk.ModifierType.BUTTON1_MASK)
        assert state()[other]["clicks"] == 0, state()
        # The button can interpret a press and release at the same point
        # as a click. Record this separately to show why retrying is unsafe.
        interrupted_drag = dict(released=True, stoppedAtOrigin=True, clicksOnRelease=state()[name]["clicks"] - 2)
        # Lose the reply after a real mouse-down. The runtime must release
        # the button even though it never entered its normal drag loop.
        timeout_after_down = program + """
fixture_run = subprocess.run
def lose_reply(args, **kwargs):
    result = fixture_run(args, **kwargs)
    if args[:2] == ['xdotool', 'mousedown']:
        raise subprocess.TimeoutExpired(args, 3)
    return result
subprocess.run = lose_reply
""" + "\ntry:" + dispatcher
        invoke("drag", **request, **{"from": origin}, to={"kind": "point", "x": 245, "y": 138},
               native=physical["native"], maxNodes=40, foreground=True,
               runtime_source=timeout_after_down, expected_error="input_unverified",
               measure="release after lost mouse-down reply")
        assert not (input_mask() & Gdk.ModifierType.BUTTON1_MASK)
        assert state()[other]["clicks"] == 0, state()
        interrupted_drag.update(lostReplyReleased=True)
    else:
        assert not caps["foregroundInput"] and not caps["windowCapture"], caps
        invoke("click", **physical, expected_error="unsupported_capability")
        invoke("screenshot", **capture, expected_error="unsupported_capability")
        assert state() == after and not capture_path.exists()

    # Exercise edits against the real AT-SPI text implementation, including
    # changes after the visible prefix and a toggle with a reused object path.
    edit_checks = None
    if not manual_monitors:
        editor = other if state()[name]["active"] else name
        selected = by_name[editor]
        focus = {key: state()[key]["active"] for key in by_name}

        def revise(revision):
            (directory / "edit").write_text(editor + ":" + revision)
            wait_for("fixture edit", lambda: state().get("report", {}).get("text") == "x" * 120 + revision)

        def control_request(label, state_marker=""):
            current = snapshot(selected)
            line = next((line for line in current["treeText"].splitlines()
                         if f'"{label}"' in line and state_marker in line), None)
            assert line, current["treeText"]
            index = int(line.split()[0])
            token = current["elements"][index - 1]
            assert token, line
            native = dict(foreground=False, frame=current["window"]["frame"],
                          title=current["window"]["title"], elements={index: token})
            if "display" in current:
                native["display"] = current["display"]
            return dict(app={"kind": "window", "id": selected["id"]}, maxNodes=40,
                        native=native, controlFile=str(control), elementIndex=index)

        revise("A")
        stale_edit = control_request("Report title")
        revise("B")
        invoke("readText", **stale_edit, expected_error="stale_observation",
               measure="refused read after clipped suffix changed")
        invoke("setValue", **stale_edit, value="Do not apply", expected_error="stale_observation",
               measure="refused stale edit")
        assert state()["report"]["text"] == "x" * 120 + "B"
        def select(start, end):
            (directory / "selection").write_text(json.dumps([start, end]))
            wait_for("GTK selection", lambda: state()["report"]["selection"] == [start, end])

        select(0, 5)
        caret = state()["report"]["caret"]
        stale_range = control_request("Report title", "(text selected)")
        select(2, 5)
        assert state()["report"]["caret"] == caret
        invoke("readText", **stale_range, expected_error="stale_observation",
               measure="refused read after selection changed")
        invoke("type", **stale_range, text="Unwanted", expected_error="stale_observation",
               measure="refused selection change at same caret")
        assert state()["report"]["text"] == "x" * 120 + "B"
        replace = invoke("type", **control_request("Report title", "(text selected)"), text="東京📊",
                         measure="replace selection")["action"]
        assert replace["verification"]["state"] == "verified", replace
        assert state()["report"]["text"] == "xx東京📊" + "x" * 115 + "B"
        title = "Résumé · 東京 📊"
        long_title = title * 52
        assert len(long_title) > 500
        for op, payload, expected in [("setValue", dict(value=title), title),
                                      ("setValue", dict(value=long_title), long_title),
                                      ("setValue", dict(value=""), ""),
                                      ("type", dict(text=long_title), long_title)]:
            edit = invoke(op, **control_request("Report title"), **payload,
                          measure=op + (" long Unicode" if len(expected) > 500 else " Unicode" if expected else " empty"))["action"]
            assert edit["verification"]["state"] == "verified" and edit["delivery"] == "background", edit
            assert state()["report"]["text"] == expected
            field = invoke("readText", **control_request("Report title"))["fieldText"]
            assert field["value"] == expected
        select(len(title), len(title) * 2)
        field = invoke("readText", **control_request("Report title", "(text selected)"),
                       measure="read Unicode selection")["fieldText"]
        units = len(title.encode("utf-16-le")) // 2
        assert field == {"value": long_title, "selection": {"start": units, "end": 2 * units}}
        def toggle_request():
            toggle = control_request("Include headers", "(unchecked)")
            toggle.update(target=dict(kind="element", index=toggle.pop("elementIndex")),
                          button="left", clickCount=1, foreground=False)
            return toggle

        # Reuse the exact same GTK checkbox and geometry for another report.
        stale_toggle = toggle_request()
        assert '"Report A"' in snapshot(selected)["treeText"]
        (directory / "section").write_text("Report B")
        wait_for("report change", lambda: state()["report"]["section"] == "Report B")
        invoke("click", **stale_toggle, expected_error="stale_observation", measure="refused changed group")
        assert not state()["report"]["headers"]
        # Delay a real AT-SPI action lookup until GTK has reassigned the
        # same checkbox to another report. No input should land on it.
        program, dispatcher = source.rsplit("\ntry:", 1)
        switch_during_lookup = program + f"""
from pathlib import Path
fixture_state = Path({str(state_path)!r})
fixture_name = Atspi.Action.get_action_name
def switch_report(iface, index):
    name = fixture_name(iface, index)
    fixture_state.with_name("section").write_text("Report C")
    deadline = time.monotonic() + 3
    while json.loads(fixture_state.read_text())["report"]["section"] != "Report C":
        if time.monotonic() >= deadline:
            raise RuntimeError("GTK did not switch reports.")
        time.sleep(0.01)
    return name
Atspi.Action.get_action_name = staticmethod(switch_report)
""" + "\ntry:" + dispatcher
        invoke("secondaryAction", **control_request("Include headers", "(unchecked)"), action="click",
               runtime_source=switch_during_lookup, expected_error="stale_observation",
               measure="refused switch during action lookup")
        assert state()["report"]["section"] == "Report C" and not state()["report"]["headers"]
        toggle = toggle_request()
        assert stale_toggle["target"] == toggle["target"]
        invoke("click", **toggle, measure="toggle")
        wait_for("checked toggle", lambda: state()["report"]["headers"])
        control_request("Include headers", "(checked)")
        invoke("click", **toggle, expected_error="stale_observation", measure="refused duplicate toggle")
        assert state()["report"]["headers"]
        assert focus == {key: state()[key]["active"] for key in by_name}
        edit_checks = dict(exactUnicode=True, longUnicode=True, replacedSelection=True,
                           changedSelectionRefused=True, staleEditRefused=True, changedGroupRefused=True,
                           changedDuringLookupRefused=True, duplicateToggleRefused=True,
                           focusUnchanged=True)
        if backend == "x11":
            edit_checks["largeReport"] = check_large_report(directory, invoke, state, editor,
                                                           control_request("Activate " + editor), command)

    print(json.dumps(dict(session=session, backend=backend, capabilities=caps, before=before, after_background=after,
                          final=state(), capture_size=capture_size, control_frame=control_frame,
                          protected_capture_refused=protected_capture_refused,
                          portal_started_by_probe=portal_started_by_probe,
                          display_checks=display_checks, edit_checks=edit_checks, interrupted_drag=interrupted_drag,
                          elapsed_ms=measurements), indent=2))


BACKENDS = ("x11", "x11-editors", "wayland", "sway", "x11-monitors", "wayland-desktop")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--gtk-target":
        gtk_target(Path(sys.argv[2]))
    elif len(sys.argv) == 3 and sys.argv[1] == "--session" and sys.argv[2] in BACKENDS:
        backend = sys.argv[2]
        if backend == "x11-monitors" and (sys.platform != "linux" or os.environ.get("XDG_SESSION_TYPE") != "x11"
                                          or not all(os.environ.get(key) for key in ("DISPLAY", "DBUS_SESSION_BUS_ADDRESS"))):
            sys.exit("Run x11-monitors in a disposable graphical Linux X11 session with its session D-Bus.")
        if backend == "wayland-desktop" and (sys.platform != "linux" or os.environ.get("XDG_SESSION_TYPE") != "wayland"
                                             or not all(os.environ.get(key) for key in ("WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"))):
            sys.exit("Run wayland-desktop inside a graphical Linux Wayland session with its session D-Bus.")
        source = sys.stdin.read()
        if not source.strip():
            sys.exit("Pipe the production Linux runtime into this fixture")
        with TemporaryDirectory(prefix="tabs-linux-handoff-") as path:
            directory = Path(path)
            try:
                with ExitStack() as stack:
                    # A cold portal probe can also activate the document portal
                    # on Weston. Only unmount inside our own XDG_RUNTIME_DIR.
                    if backend in ("wayland", "sway"):
                        def unmount_document_portal():
                            mount = directory / "doc"
                            if mount.is_mount():
                                subprocess.run(["fusermount3", "-u", str(mount)], check=True, timeout=5)

                        stack.callback(unmount_document_portal)
                    run_session(backend, source, directory, stack)
            except Exception:
                for log in sorted(directory.glob("*.log")):
                    print(f"{log.name}\n{log.read_text()}", file=sys.stderr)
                raise
    elif sys.platform == "linux" and len(sys.argv) == 2 and sys.argv[1] in BACKENDS:
        backend = sys.argv[1]
        prefix = ["xvfb-run", "-a", "-s", "-screen 0 1024x768x24 -nolisten tcp"] if backend in ("x11", "x11-editors") else []
        bus = [] if backend in ("x11-monitors", "wayland-desktop") else ["dbus-run-session", "--"]
        child = subprocess.run([*prefix, *bus, sys.executable, __file__, "--session", backend], check=False)
        sys.exit(child.returncode)
    else:
        sys.exit(f"On Linux, pipe LINUX_RUNTIME to {sys.argv[0]} {'|'.join(BACKENDS)}")
