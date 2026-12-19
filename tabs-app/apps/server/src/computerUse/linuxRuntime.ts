import { MAX_MAX_NODES, MAX_SELECTION_FIELD_LENGTH, MAX_TYPE_LENGTH } from "./commands.ts";
import { BLOCKED_APP_FRAGMENTS, SENSITIVE_LABEL_SOURCE } from "./sensitive.ts";

/**
 * The Linux runtime: a Python 3 AT-SPI adapter run with `python3 -` (script on stdin, request in
 * the COMPUTER_USE_REQUEST environment variable). It follows the design of Orca's
 * native/computer-use-linux/runtime.py (MIT, (c) 2026 Lovecast Inc.) but is a compact rewrite
 * that speaks Tabs' request and response JSON. Needs PyGObject with AT-SPI (gir1.2-atspi-2.0),
 * and xdotool for pointer and key input on X11. Wayland blocks synthetic input, so pointer and
 * key actions fail there with a clear message while accessibility actions keep working.
 *
 * Keep this source free of backticks and dollar-brace sequences other than the
 * interpolations; it lives in a template literal.
 */
export const LINUX_RUNTIME = String.raw`
import ctypes as C
import hashlib, json, os, re, shutil, struct, subprocess, time, zlib
import xml.etree.ElementTree as ET

try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except Exception:
    Atspi = None


SENSITIVE_RE = re.compile(${JSON.stringify(SENSITIVE_LABEL_SOURCE)}, re.I)
BLOCKED_APPS = ${JSON.stringify(BLOCKED_APP_FRAGMENTS)}
EDIT_FIELDS = ("text", "entry", "combo box")
# Apply the sensitive-label guard more broadly than the set of fields we can read and edit.
EDITABLE = EDIT_FIELDS + ("password text", "terminal", "paragraph")
TRANSPARENT = ("panel", "filler", "section", "unknown", "scroll pane", "viewport", "split pane", "layered pane", "redundant object")
VALUE_ROLES = ("text", "entry", "password text", "check box", "radio button", "slider", "spin button", "combo box", "toggle button", "progress bar")
MAX_DEPTH = 40
CONTROL_SCAN_LIMIT = ${MAX_MAX_NODES}
TEXT_READ_LIMIT = 500
EDIT_GUARD_LIMIT = ${MAX_TYPE_LENGTH}
SELECTION_FIELD_LIMIT = ${MAX_SELECTION_FIELD_LENGTH}
XKEYS = {"return": "Return", "tab": "Tab", "space": "space", "escape": "Escape", "backspace": "BackSpace", "forwarddelete": "Delete",
         "left": "Left", "right": "Right", "up": "Up", "down": "Down", "home": "Home", "end": "End", "pageup": "Prior", "pagedown": "Next",
         "=": "equal", "-": "minus", "[": "bracketleft", "]": "bracketright", "'": "apostrophe", ";": "semicolon",
         "\\": "backslash", ",": "comma", "/": "slash", ".": "period", chr(96): "grave",
         **{"f%d" % n: "F%d" % n for n in range(1, 13)}}
XMODS = {"control": "ctrl", "option": "alt", "shift": "shift", "super": "super", "command": "super"}


class Fail(Exception):
    def __init__(self, code, message):
        Exception.__init__(self, message)
        self.code = code
        self.message = message


def clip(text, limit):
    flat = re.sub(r"[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+", " ", str(text))
    return flat[:limit] + "..." if len(flat) > limit else flat


def guard(fn, default=None):
    try:
        value = fn()
        return default if value is None else value
    except Exception:
        return default


def name_of(node):
    return guard(lambda: node.get_name(), "") or ""


def role_of(node):
    return guard(lambda: node.get_role_name(), "") or ""


def children(node):
    count = guard(lambda: node.get_child_count(), 0)
    out = []
    for i in range(count):
        child = guard(lambda: node.get_child_at_index(i))
        if child is not None:
            out.append(child)
    return out


def checked_children(node, remaining):
    # Input and capture require complete evidence. Bound the work before
    # retrieving a possibly enormous array of siblings over D-Bus.
    count = node.get_child_count()
    if type(count) is not int or not 0 <= count <= remaining:
        raise ValueError("Invalid or excessive accessibility child count.")
    result = []
    for i in range(count - 1, -1, -1):
        if len(result) and len(result) % 16 == 0:
            check_control()
        child = node.get_child_at_index(i)
        if child is None:
            raise ValueError("Unreadable accessibility child.")
        result.append(child)
    return result


def has_state(node, state):
    return guard(lambda: node.get_state_set().contains(state), False)


# Qt's AT-SPI bridge uses QString (UTF-16) offsets and insertion lengths.
# GTK uses code point offsets and a UTF-8 byte count for InsertText.
def text_length(value):
    return len(value.encode("utf-16-le")) // 2 if toolkit == "qt" else len(value)


def text_index(value, offset):
    if toolkit != "qt" or offset < 0:
        return offset
    # A split surrogate is an invalid offset. Let the position check fail.
    return len(value.encode("utf-16-le")[:offset * 2].decode("utf-16-le"))


def text_preview(node):
    def read():
        iface = node.get_text_iface()
        if iface is None:
            return "", False
        count = Atspi.Text.get_character_count(iface)
        if type(count) is not int or count < 0:
            return None
        length = min(count, TEXT_READ_LIMIT)
        value = Atspi.Text.get_text(iface, 0, length)
        return (value, count > length) if text_length(value) == length else None
    return guard(read, (None, False))


def control_identity(node, require_known=False):
    # Read the role and label only once. A D-Bus failure while classifying
    # a field cannot safely fall back to a blank label and an exposed value.
    kind = node.get_role()
    if kind is None or kind == Atspi.Role.INVALID or (require_known and kind == Atspi.Role.UNKNOWN):
        return None
    # get_role_name() makes a second GetRole round trip in short-lived
    # clients. libatspi uses this same local lookup for standard roles.
    if (hasattr(Atspi, "role_get_name") and Atspi.Role.INVALID < kind < getattr(Atspi.Role, "LAST_DEFINED", 0)
            and kind != Atspi.Role.EXTENDED):
        role = Atspi.role_get_name(kind)
    else:
        role = node.get_role_name()
    # get_role_name is the unlocalized AT-SPI identifier, printed unquoted.
    # Reject malformed roles before collecting any text from the control.
    if not role or len(role) > 128 or not re.fullmatch(r"[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*", role):
        return None
    if role == "password text" or kind == Atspi.Role.PASSWORD_TEXT:
        return role, "", True
    label = node.get_name()
    if label is None:
        return None
    if role in EDITABLE:
        description = node.get_description()
        if description is None:
            return None
        if SENSITIVE_RE.search(label + " " + description):
            return role, "", True
    return role, label, False


def is_secure(node):
    identity = guard(lambda: control_identity(node))
    return identity is None or identity[2]


def frame_of(node):
    rect = guard(lambda: Atspi.Component.get_extents(node.get_component_iface(), Atspi.CoordType.SCREEN))
    if rect is None:
        return None
    return {"x": rect.x, "y": rect.y, "width": rect.width, "height": rect.height}


def desktop_apps():
    desktop = Atspi.get_desktop(0)
    return [a for a in children(desktop)]


def app_info(app):
    return {"name": name_of(app), "bundleId": None, "pid": guard(lambda: app.get_process_id(), 0)}


def bind_toolkit(app):
    global toolkit
    toolkit = guard(lambda: app.get_toolkit_name().strip().lower(), "")
    return app


def resolve_app(sel):
    apps = desktop_apps()
    if sel["kind"] == "pid":
        found = [a for a in apps if app_info(a)["pid"] == sel["pid"]]
        if found:
            return bind_toolkit(found[0])
        raise Fail("app_not_found", "No running app has pid %d. Call computer_list_apps." % sel["pid"])
    q = sel["query"].lower()
    exact = [a for a in apps if name_of(a).lower() == q]
    partial = exact or [a for a in apps if q in name_of(a).lower()]
    if len(partial) == 1:
        return bind_toolkit(partial[0])
    if len(partial) > 1:
        raise Fail("app_not_found", 'App "%s" is ambiguous: %s. Use pid:N.' % (sel["query"], ", ".join(name_of(a) for a in partial[:6])))
    raise Fail("app_not_found", 'No running app matches "%s". Call computer_list_apps.' % sel["query"])


def reject_blocked(app):
    hay = name_of(app).lower()
    if any(b in hay for b in BLOCKED_APPS):
        raise Fail("app_blocked", name_of(app) + " is a password manager and is off limits to computer use.")



native_request = None
native_window = None
native_xid = None
toolkit = ""
x11 = None


def session_type():
    if os.environ.get("WAYLAND_DISPLAY") or os.environ.get("XDG_SESSION_TYPE") == "wayland":
        return "wayland"
    return "x11" if os.environ.get("DISPLAY") else "headless"


def portal_capabilities():
    # Introspection can activate the portal without requesting a screen or input session.
    try:
        result = subprocess.run(
            ["gdbus", "introspect", "--session", "--dest", "org.freedesktop.portal.Desktop",
             "--object-path", "/org/freedesktop/portal/desktop", "--xml"],
            capture_output=True, check=True, text=True, timeout=1)
        node = ET.fromstring(result.stdout)
    except (OSError, subprocess.SubprocessError, UnicodeError, ET.ParseError):
        return []
    if node.tag != "node":
        return []
    interfaces = {interface.get("name") for interface in node.findall("interface")}
    return [name for name in ("ScreenCast", "RemoteDesktop") if "org.freedesktop.portal." + name in interfaces]


class Visual(C.Structure):
    _fields_ = [("extension_data", C.c_void_p), ("visualid", C.c_ulong), ("visual_class", C.c_int),
                ("red_mask", C.c_ulong), ("green_mask", C.c_ulong), ("blue_mask", C.c_ulong)]


class XImage(C.Structure):
    _fields_ = [("width", C.c_int), ("height", C.c_int), ("xoffset", C.c_int), ("format", C.c_int),
                ("data", C.c_void_p), ("byte_order", C.c_int), ("bitmap_unit", C.c_int),
                ("bitmap_bit_order", C.c_int), ("bitmap_pad", C.c_int), ("depth", C.c_int),
                ("bytes_per_line", C.c_int), ("bits_per_pixel", C.c_int),
                ("red_mask", C.c_ulong), ("green_mask", C.c_ulong), ("blue_mask", C.c_ulong)]


class XRRMonitorInfo(C.Structure):
    _fields_ = [
        ("name", C.c_ulong), ("primary", C.c_int), ("automatic", C.c_int),
        ("noutput", C.c_int), ("x", C.c_int), ("y", C.c_int),
        ("width", C.c_int), ("height", C.c_int), ("mwidth", C.c_int), ("mheight", C.c_int),
        ("outputs", C.POINTER(C.c_ulong)),
    ]


class X11:
    def __init__(self):
        self.lib = C.CDLL("libX11.so.6")
        ul, i, p = C.c_ulong, C.c_int, C.c_void_p
        self.bind(self.lib, "XOpenDisplay", p, C.c_char_p)
        self.bind(self.lib, "XDefaultRootWindow", ul, p)
        self.bind(self.lib, "XDefaultScreen", i, p)
        self.bind(self.lib, "XDefaultVisual", C.POINTER(Visual), p, i)
        self.bind(self.lib, "XInternAtom", ul, p, C.c_char_p, i)
        self.bind(self.lib, "XGetSelectionOwner", ul, p, ul)
        self.bind(self.lib, "XGetWindowProperty", i, p, ul, ul, C.c_long, C.c_long, i, ul,
                  C.POINTER(ul), C.POINTER(i), C.POINTER(ul), C.POINTER(ul), C.POINTER(p))
        self.bind(self.lib, "XQueryPointer", i, p, ul, C.POINTER(ul), C.POINTER(ul),
                  *([C.POINTER(i)] * 4), C.POINTER(C.c_uint))
        self.bind(self.lib, "XTranslateCoordinates", i, p, ul, ul, i, i, C.POINTER(i), C.POINTER(i), C.POINTER(ul))
        self.bind(self.lib, "XQueryTree", i, p, ul, C.POINTER(ul), C.POINTER(ul), C.POINTER(p), C.POINTER(C.c_uint))
        self.bind(self.lib, "XGetInputFocus", i, p, C.POINTER(ul), C.POINTER(i))
        self.bind(self.lib, "XGetGeometry", i, p, ul, C.POINTER(ul), C.POINTER(i), C.POINTER(i),
                  *([C.POINTER(C.c_uint)] * 4))
        self.bind(self.lib, "XGetImage", C.POINTER(XImage), p, ul, i, i, C.c_uint, C.c_uint, ul, i)
        self.bind(self.lib, "XDestroyImage", i, C.POINTER(XImage))
        self.bind(self.lib, "XFreePixmap", i, p, ul)
        self.bind(self.lib, "XFree", i, p)
        self.bind(self.lib, "XSync", i, p, i)
        self.bind(self.lib, "XSetErrorHandler", p, p)
        self.handle = self.lib.XOpenDisplay(None)
        if not self.handle:
            raise ValueError("Could not open the X server.")
        self.error = False
        self.on_error = C.CFUNCTYPE(i, p, p)(self.record_error)
        self.lib.XSetErrorHandler(self.on_error)
        self.root = self.lib.XDefaultRootWindow(self.handle)
        self.randr = guard(self.open_randr)
        self.composite = guard(lambda: C.CDLL("libXcomposite.so.1"))
        if self.composite:
            self.bind(self.composite, "XCompositeQueryExtension", i, p, C.POINTER(i), C.POINTER(i))
            self.bind(self.composite, "XCompositeNameWindowPixmap", ul, p, ul)
            if not self.composite.XCompositeQueryExtension(self.handle, C.byref(i()), C.byref(i())):
                self.composite = None

    @staticmethod
    def bind(lib, name, result, *args):
        fn = getattr(lib, name)
        fn.restype, fn.argtypes = result, args

    def record_error(self, _display, _event):
        self.error = True
        return 0

    def open_randr(self):
        lib = C.CDLL("libXrandr.so.2")
        integer = C.POINTER(C.c_int)
        self.bind(lib, "XRRQueryVersion", C.c_int, C.c_void_p, integer, integer)
        major, minor = C.c_int(), C.c_int()
        if not lib.XRRQueryVersion(self.handle, C.byref(major), C.byref(minor)) or (major.value, minor.value) < (1, 5):
            return None
        self.bind(lib, "XRRGetMonitors", C.POINTER(XRRMonitorInfo), C.c_void_p, C.c_ulong, C.c_int, integer)
        self.bind(lib, "XRRFreeMonitors", None, C.POINTER(XRRMonitorInfo))
        return lib

    def monitor_layout(self):
        if not self.randr:
            return None
        count = C.c_int()
        monitors = self.randr.XRRGetMonitors(self.handle, self.root, 1, C.byref(count))
        if not monitors:
            return None
        try:
            return sorted([
                (m.name, m.primary, m.x, m.y, m.width, m.height, m.mwidth, m.mheight,
                 sorted(m.outputs[j] for j in range(m.noutput)))
                for m in monitors[:count.value]
            ])
        finally:
            self.randr.XRRFreeMonitors(monitors)

    def atom(self, name):
        return self.lib.XInternAtom(self.handle, name.encode("ascii"), True)

    def property32(self, window, name):
        atom = self.atom(name)
        if not atom:
            return []
        actual, fmt, count, left, data = C.c_ulong(), C.c_int(), C.c_ulong(), C.c_ulong(), C.c_void_p()
        status = self.lib.XGetWindowProperty(self.handle, window, atom, 0, 65536, False, 0,
                                            C.byref(actual), C.byref(fmt), C.byref(count), C.byref(left), C.byref(data))
        try:
            if status == 0 and data and fmt.value == 32:
                return list(C.cast(data, C.POINTER(C.c_ulong))[:count.value])
            return []
        finally:
            if data:
                self.lib.XFree(data)

    def translate(self, src, dst, x, y):
        dx, dy, child = C.c_int(), C.c_int(), C.c_ulong()
        okay = self.lib.XTranslateCoordinates(self.handle, src, dst, x, y, C.byref(dx), C.byref(dy), C.byref(child))
        if not okay:
            return None
        return dx.value, dy.value, child.value

    def frame(self, window):
        root, x, y = C.c_ulong(), C.c_int(), C.c_int()
        w, h, border, depth = [C.c_uint() for _ in range(4)]
        ok = self.lib.XGetGeometry(self.handle, window, C.byref(root), C.byref(x), C.byref(y),
                                   C.byref(w), C.byref(h), C.byref(border), C.byref(depth))
        if ok and root.value == self.root:
            point = self.translate(window, self.root, 0, 0)
            if point:
                return {"x": point[0], "y": point[1], "width": w.value, "height": h.value}
        return None

    def parent_window(self, window):
        root, parent, data, count = C.c_ulong(), C.c_ulong(), C.c_void_p(), C.c_uint()
        ok = self.lib.XQueryTree(self.handle, window, C.byref(root), C.byref(parent), C.byref(data), C.byref(count))
        if data:
            self.lib.XFree(data)
        return parent.value if ok and root.value == self.root else None

    def window_anchor(self, window):
        current = window
        for _ in range(32):
            parent = self.parent_window(current)
            if not parent:
                break
            if parent == self.root:
                return current
            current = parent
        return None

    def input_focus(self):
        window, revert = C.c_ulong(), C.c_int()
        ok = self.lib.XGetInputFocus(self.handle, C.byref(window), C.byref(revert))
        return window.value if ok else None

    def keyboard_target(self, client, pid):
        # GTK can focus an input-only child. The WM frame can contain other
        # clients, so require an unbroken path to the exact approved client.
        current = focused = self.input_focus()
        for _ in range(32):
            if not current or current in (1, self.root):  # None, PointerRoot or desktop.
                break
            owner = self.property32(current, "_NET_WM_PID")
            if current == client:
                return focused if owner == [pid] and self.input_focus() == focused else None
            if owner and owner != [pid]:
                break
            current = self.parent_window(current)
        return None

    def pointer_state(self):
        root, child = C.c_ulong(), C.c_ulong()
        rx, ry, wx, wy = (C.c_int() for _ in range(4))
        mask = C.c_uint()
        ok = self.lib.XQueryPointer(self.handle, self.root, C.byref(root), C.byref(child),
                                    C.byref(rx), C.byref(ry), C.byref(wx), C.byref(wy), C.byref(mask))
        return (rx.value, ry.value, mask.value) if ok and root.value == self.root else None

    def capture_available(self):
        if not self.composite:
            return False
        atom = self.atom("_NET_WM_CM_S" + str(self.lib.XDefaultScreen(self.handle)))
        return bool(atom and self.lib.XGetSelectionOwner(self.handle, atom))

    def capture(self, window, frame):
        if not self.capture_available():
            raise Fail("unsupported_capability", "This X11 session has no compositor-backed window capture.")
        self.error = False
        pixmap = self.composite.XCompositeNameWindowPixmap(self.handle, window)
        self.lib.XSync(self.handle, False)
        if not pixmap or self.error:
            raise Fail("screenshot_failed", "The X11 compositor did not expose this window.")
        try:
            w, h = frame["width"], frame["height"]
            if w <= 0 or h <= 0 or w * h > 40_000_000:
                raise Fail("screenshot_failed", "The selected window has an unsupported capture size.")
            image = self.lib.XGetImage(self.handle, pixmap, 0, 0, w, h, C.c_ulong(-1), 2)
            if not image:
                raise Fail("screenshot_failed", "Could not read the selected window's compositor surface.")
            try:
                data = image.contents
                masks = (data.red_mask, data.green_mask, data.blue_mask)
                if masks == (0, 0, 0) and data.depth in (24, 32):
                    visual = self.lib.XDefaultVisual(self.handle, self.lib.XDefaultScreen(self.handle)).contents
                    masks = (visual.red_mask, visual.green_mask, visual.blue_mask)
                if data.bits_per_pixel != 32 or data.byte_order != 0 or masks != (0xff0000, 0xff00, 0xff):
                    raise Fail("unsupported_capability", "This X11 compositor uses an unsupported pixel format.")
                raw = C.string_at(data.data, data.bytes_per_line * h)
                encoder = zlib.compressobj()
                body = []
                for y in range(h):
                    start = y * data.bytes_per_line
                    source = raw[start:start + w * 4]
                    row = bytearray(w * 3)
                    row[0::3], row[1::3], row[2::3] = source[2::4], source[1::4], source[0::4]
                    body.append(encoder.compress(b"\x00" + row))
                body.append(encoder.flush())
                def chunk(kind, payload):
                    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))
                return b"".join((b"\x89PNG\r\n\x1a\n",
                                 chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)),
                                 chunk(b"IDAT", b"".join(body)), chunk(b"IEND", b"")))
            finally:
                self.lib.XDestroyImage(image)
        finally:
            self.lib.XFreePixmap(self.handle, pixmap)


def get_x11():
    global x11
    if x11 is None and session_type() == "x11":
        x11 = guard(X11, False)
    return x11


def permissions():
    session = session_type()
    reachable = Atspi is not None and session != "headless" and guard(lambda: Atspi.get_desktop(0).get_child_count() >= 0, False)
    server = get_x11()
    # Real X11 input requires a window manager, xdotool, and an active X server.
    physical = bool(reachable and server and shutil.which("xdotool") and server.property32(server.root, "_NET_SUPPORTING_WM_CHECK"))
    capture = bool(reachable and server and server.capture_available())
    if session == "headless":
        details = "No X11 or Wayland desktop session is available."
    elif session == "wayland":
        portals = portal_capabilities()
        details = "Wayland AT-SPI accessibility is available. " if reachable else "Wayland AT-SPI is unreachable. "
        details += ("Advertised portals: " + ", ".join(portals) + ". ") if portals else "No ScreenCast or RemoteDesktop portal was detected. "
        details += "Window capture and physical input are unavailable until Tabs supports compositor-approved sessions."
    elif not reachable:
        details = "AT-SPI is unreachable. Check the desktop accessibility bus and install python3-gi and gir1.2-atspi-2.0."
    else:
        details = "X11 AT-SPI accessibility is available. "
        details += "Scoped capture uses the X11 compositor. " if capture else "No XComposite window capture is available. "
        details += "Physical input requires the selected window in front." if physical else "Physical input requires xdotool and an EWMH window manager."
    return {"accessibility": bool(reachable), "screenRecording": "unknown", "capabilities": {
        "session": session, "windowSelection": bool(reachable), "accessibilityActions": bool(reachable),
        "windowCapture": capture, "foregroundInput": physical, "details": details
    }}


def windows_of(app):
    return [node for node in children(app) if role_of(node) in ("frame", "window", "dialog", "alert", "file chooser")]


def process_start(pid):
    def read():
        with open("/proc/%d/stat" % pid) as file:
            return file.read().rsplit(")", 1)[1].split()[19]
    return guard(read, "")


def path_of(node):
    return guard(lambda: node.path, "") or ""


def window_identity(app, win):
    pid = app_info(app)["pid"]
    start, path = process_start(pid), path_of(win)
    if not start or not path:
        return ""
    bus = guard(lambda: win.app.bus_name, "") or ""
    return json.dumps([pid, start, bus, path], separators=(",", ":"))


def window_choices():
    wins = []
    for app in desktop_apps():
        if name_of(app).lower() in ("tabs", "tabs ide"):
            continue
        try:
            reject_blocked(app)
        except Fail:
            continue
        for win in windows_of(app):
            identity = window_identity(app, win)
            if identity:
                info = app_info(app)
                wins.append({"id": identity, "app": info["name"], "title": name_of(win), "pid": info["pid"],
                             "frame": frame_of(win) or {"x": 0, "y": 0, "width": 0, "height": 0}})
    return wins


def x11_window(app, win):
    server = get_x11()
    f = frame_of(win)
    if not server or not f:
        return None
    pid = app_info(app)["pid"]
    # A geometry match is used only when it is unique in both APIs.
    if sum(frame_of(other) == f for other in windows_of(app)) != 1:
        return None
    clients = server.property32(server.root, "_NET_CLIENT_LIST_STACKING")
    def matches_frame(window):
        if server.frame(window) == f:
            return True
        anchor = server.window_anchor(window)
        return anchor and server.frame(anchor) == f

    matches = [window for window in clients if server.property32(window, "_NET_WM_PID") == [pid] and matches_frame(window)]
    return matches[0] if len(matches) == 1 else None


def x11_display_ref(app, win):
    xid = x11_window(app, win)
    if xid is None:
        return None
    layout = get_x11().monitor_layout()
    if not layout:
        return str(xid)
    signature = hashlib.sha256(json.dumps(layout, separators=(",", ":")).encode()).hexdigest()
    return "%d:%s" % (xid, signature)


def resolve_exact(req):
    global native_request, native_window, native_xid
    pid = json.loads(req["app"]["id"])[0]
    app = resolve_app({"kind": "pid", "pid": pid})
    reject_blocked(app)
    if name_of(app).lower() in ("tabs", "tabs ide"):
        raise Fail("app_blocked", "Tabs cannot operate its own desktop controls.")
    wins = [win for win in windows_of(app) if window_identity(app, win) == req["app"]["id"]]
    if len(wins) != 1:
        raise Fail("window_stale", "The selected window closed or no longer has a unique accessibility identity.")
    native_request, native_window = req, wins[0]
    native_xid = x11_window(app, native_window)
    check_layout(app)
    return app


def check_control():
    control = native_request.get("controlFile") if native_request else None
    if control and not os.path.exists(control):
        raise Fail("user_turn", "The user has taken control.")


def check_layout(app, reobserve=False):
    check_control()
    expected = native_request.get("native", {})
    if not reobserve and "title" in expected:
        guard(lambda: native_window.clear_cache())
        if name_of(native_window) != expected["title"]:
            raise Fail("stale_observation", "The selected window title changed. Check the current document before continuing.")
    if has_state(native_window, Atspi.StateType.DEFUNCT) or window_identity(app, native_window) != native_request["app"]["id"]:
        raise Fail("window_stale", "The selected window is no longer available.")
    frame = frame_of(native_window) or {"x": 0, "y": 0, "width": 0, "height": 0}
    if not reobserve and (expected.get("frame") is not None and expected["frame"] != frame or
                         expected.get("display") is not None and expected["display"] != x11_display_ref(app, native_window)):
        raise Fail("stale_observation", "The window moved, resized or changed its X11 display layout.")
    return frame


def control_state(states, role):
    if role in ("check box", "check menu item", "radio button", "radio menu item", "toggle button", "switch"):
        if states.contains(Atspi.StateType.INDETERMINATE):
            return "mixed"
        return "checked" if states.contains(Atspi.StateType.CHECKED) else "unchecked"
    if states.contains(Atspi.StateType.EXPANDABLE):
        return "expanded" if states.contains(Atspi.StateType.EXPANDED) else "collapsed"
    return None


def edit_position(iface, value):
    length = text_length(value)
    caret = Atspi.Text.get_caret_offset(iface)
    count = Atspi.Text.get_n_selections(iface)
    if type(caret) is not int or not -1 <= caret <= length or type(count) is not int or count not in (0, 1):
        return None
    caret = text_index(value, caret)
    if not count:
        return caret, None
    selected = Atspi.Text.get_selection(iface, 0)
    start, end = sorted((selected.start_offset, selected.end_offset))
    if type(start) is int and type(end) is int and 0 <= start <= end <= length:
        return caret, (text_index(value, start), text_index(value, end)) if start != end else None
    return None


def edit_state(el, allow_selection=False):
    iface = guard(lambda: el.get_text_iface())
    value = guard(lambda: read_complete_text(iface, allow_selection=allow_selection))
    if value is None:
        return (*text_preview(el), None)
    # Moving either end of a selection matters, even when the caret and
    # visible prefix stay unchanged. Bind the value without exposing it.
    position = guard(lambda: edit_position(iface, value))
    if position is None:
        return value, False, None
    return value, False, (hashlib.sha256(value.encode("utf-8")).hexdigest(), *position)


def control_info(el):
    identity = control_identity(el)
    states = el.get_state_set()
    if identity is None or states is None or states.contains(Atspi.StateType.DEFUNCT):
        return None
    return describe_control(el, identity, states)


def describe_control(el, identity, states):
    role, label, secure = identity
    selected = states.contains(Atspi.StateType.SELECTED)
    focused = states.contains(Atspi.StateType.FOCUSED)
    # Qt also marks the selected document tab focused, even in an inactive
    # window. A non-focusable tab cannot be the keyboard destination.
    if toolkit == "qt" and role == "page tab" and selected and not states.contains(Atspi.StateType.FOCUSABLE):
        focused = False
    return {"el": el, "role": role, "label": label, "secure": secure,
            "state": None if secure else control_state(states, role),
            "single_line": role in ("text", "entry") and states.contains(Atspi.StateType.SINGLE_LINE),
            "editable": not secure and role in EDIT_FIELDS and states.contains(Atspi.StateType.EDITABLE),
            "focused": focused,
            "enabled": states.contains(Atspi.StateType.ENABLED) or states.contains(Atspi.StateType.SENSITIVE),
            "selected": selected}


def live_control(el):
    guard(lambda: el.clear_cache())
    current = guard(lambda: control_info(el))
    if current is None:
        raise Fail("stale_observation", "The accessibility control could not be checked.")
    return current


def container_digest(parent, live=False):
    # Cache once per observed parent. A fresh check reads this path only,
    # avoiding invalidation by a clock or progress bar in another group.
    if not parent:
        return None
    if not live and "digest" in parent:
        return parent["digest"]
    outer = container_digest(parent.get("parent"), live)
    el = parent["el"]
    if live:
        parent = live_control(el)
        if parent["secure"]:
            raise Fail("sensitive_field", "The containing control is protected.")
    identity = [outer, path_of(el), parent["role"], parent["label"], parent.get("state"),
                parent["enabled"], parent["selected"]]
    digest = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode("utf-8")).hexdigest()
    if not live:
        parent["digest"] = digest
    return digest


def node_token(node):
    return control_token(node, container_digest(node.get("parent")))


def control_token(node, container):
    path = path_of(node["el"])
    if not path:
        return None
    label = node["label"]
    identity = label if len(label) <= 120 else [hashlib.sha256(label.encode("utf-8")).hexdigest()]
    parts = [path, node["role"], identity, node.get("state"), frame_of(node["el"])]
    if node.get("edit") is not None:
        parts.append((*node["edit"], node["single_line"], node["editable"], toolkit == "qt"))
    parts.extend([node["enabled"], node["selected"], container])
    token = json.dumps(parts, separators=(",", ":"))
    return hashlib.sha256(token.encode("utf-8")).hexdigest() if reviewing_selection() else token


def check_node(node, expected):
    container = container_digest(node.get("parent"), live=True)
    el = node["el"]
    current = live_control(el)
    secure = current["secure"]
    if secure and not node["secure"]:
        raise Fail("sensitive_field", "The target became a protected control.")
    if current["role"] != node["role"]:
        raise Fail("stale_observation", "The control role changed.")
    if reviewing_selection() and native_request["native"]["selectionScope"] == "focused" and not current["focused"]:
        raise Fail("focus_changed", "The selected field lost focus.")
    if not secure and current["role"] in EDIT_FIELDS:
        current["value"], _, current["edit"] = edit_state(el, current["focused"] or reviewing_selection())
    # A short-lived replacement can disappear before this check. The
    # rediscovered selection and the live value must agree with each other.
    if native_request and native_request.get("selectionOnly") and node.get("edit") != current.get("edit"):
        raise Fail("stale_observation", "The selected field changed during the read.")
    if (not secure and native_request and native_request.get("op") in ("type", "setValue") and
            (current.get("edit") is None or len(current["value"].encode("utf-16-le")) > EDIT_GUARD_LIMIT * 2)):
        raise Fail("value_not_settable", "The current field contents could not be checked safely. Ask the user to edit it.")
    if not expected or control_token(current, container) != expected:
        raise Fail("stale_observation", "The accessibility element or its containing group changed.")
    check_control()
    return current


def frontmost_window(server):
    if not server or not native_xid:
        return None
    active = server.property32(server.root, "_NET_ACTIVE_WINDOW")
    if not active or len(active) != 1:
        return None
    if active[0] != native_xid:
        return False
    return True if has_state(native_window, Atspi.StateType.ACTIVE) else None


def check_foreground(app, x=None, y=None, dragging=False):
    if not native_request["native"]["foreground"] or not native_request.get("foreground"):
        raise Fail("background_unavailable", "This action requires granted physical input.")
    if session_type() == "wayland":
        raise Fail("unsupported_capability", "Physical input is unavailable in this Wayland session. Use accessibility actions on the selected window.")
    server = get_x11()
    if not server or not native_xid or not shutil.which("xdotool"):
        raise Fail("unsupported_capability", "The selected window cannot be mapped to a supported X11 input target.")
    f = check_layout(app)
    if not frontmost_window(server):
        raise Fail("focus_changed", "Bring the selected window to the front before sending physical input.")
    position = check_pointer(None, None, dragging)
    if x is None:
        return
    if not (f["x"] <= x < f["x"] + f["width"] and f["y"] <= y < f["y"] + f["height"]):
        raise Fail("element_not_clickable", "The point is outside the selected window.")
    hit = server.translate(server.root, server.root, x, y)
    if not hit or hit[2] != server.window_anchor(native_xid):
        raise Fail("target_occluded", "Another window or overlay covers this point.")
    return position


def check_pointer(x, y, dragging=False):
    state = get_x11().pointer_state()
    if state is None or (x is not None and state[:2] != (x, y)):
        raise Fail("focus_changed", "The pointer moved before input.")
    # XQueryPointer exposes Shift, Control, Alt, Super, AltGr and buttons
    # 1-5. Exclude the lock bits and allow only our own primary drag.
    mask = state[2]
    if dragging and not (mask & 0x100):
        raise Fail("focus_changed", "The mouse button was released during the drag.")
    if mask & (0xCD | (0x1E00 if dragging else 0x1F00)):
        raise Fail("input_busy", "A modifier key or mouse button is held down.")
    return state[:2]


def check_click_overlap(x, y, hit_path):
    # GTK can return the first matching accessible even when a later sibling
    # paints over it. Refuse competing controls instead of guessing their order.
    remaining = CONTROL_SCAN_LIMIT - 1  # Count the window itself, as in capture.
    pending = checked_children(native_window, remaining)
    unseen = list(hit_path)
    while pending:
        element = pending.pop()
        remaining -= 1
        if remaining % 16 == 0:
            check_control()
        states = element.get_state_set()
        if states is None or states.contains(Atspi.StateType.DEFUNCT):
            raise Fail("target_occluded", "An overlapping control could not be checked.")
        if element in unseen:
            unseen.remove(element)
        else:
            if not states.contains(Atspi.StateType.SHOWING):
                continue
            frame = frame_of(element)
            if frame is not None and not (frame["x"] <= x < frame["x"] + frame["width"] and
                                           frame["y"] <= y < frame["y"] + frame["height"]):
                continue
            if is_secure(element):
                raise Fail("sensitive_field", "Ask the user to handle this protected control.")
            actions = element.get_action_iface()
            if actions is not None and Atspi.Action.get_n_actions(actions) != 0:
                raise Fail("target_occluded", "Another actionable control overlaps this point.")
        pending.extend(checked_children(element, remaining - len(pending)))
    if unseen:
        raise Fail("target_occluded", "The control is no longer in the selected window.")


def check_click_hit(x, y, node):
    try:
        hit_path = click_hit_path(x, y, node)
        check_click_overlap(x, y, hit_path)
        # Enumerating siblings over D-Bus can outlive the control they
        # surround. Recheck both the binding and the point before input.
        if node is not None:
            check_node(node, node["expected"])
        if click_hit_path(x, y, node) != hit_path:
            raise Fail("target_occluded", "The control at this point changed during the hit test.")
        check_control()
        return hit_path
    except Fail:
        raise
    except Exception as error:
        raise Fail("target_occluded", "AT-SPI could not verify the controls at this point.") from error


def gtk_viewport_hit(pane, x, y):
    # GTK 3 can mark a scrolled viewport as off-screen while its children
    # remain visible. The pane then returns no hit. Require a second actual
    # AT-SPI hit from its sole viewport, never infer a target from bounds.
    blocked = Fail("target_occluded", "GTK could not confirm the control in this scroll pane.")
    point = (x, y, Atspi.CoordType.SCREEN)
    if not has_state(pane, Atspi.StateType.SHOWING) or not Atspi.Component.contains(pane.get_component_iface(), *point):
        raise blocked
    viewport = None
    for child in checked_children(pane, 3):
        role = child.get_role_name()
        states = child.get_state_set()
        if child.get_parent() != pane or states is None or states.contains(Atspi.StateType.DEFUNCT):
            raise blocked
        if role == "scroll bar" and not Atspi.Component.contains(child.get_component_iface(), *point):
            continue
        if role != "viewport" or viewport is not None or not states.contains(Atspi.StateType.VISIBLE):
            raise blocked
        viewport = child
    if viewport is None:
        raise blocked
    hit = Atspi.Component.get_accessible_at_point(viewport.get_component_iface(), *point)
    if hit is None or hit.get_parent() != viewport or not Atspi.Component.contains(hit.get_component_iface(), *point):
        raise blocked
    return hit


def click_hit_path(x, y, node):
    target = node["el"] if node is not None else None
    hit = native_window
    scrolled = False
    for _ in range(MAX_DEPTH):
        component = hit.get_component_iface()
        if component is None:
            if hit == native_window:
                raise Fail("target_occluded", "The selected window could not be hit-tested.")
            break
        next_hit = Atspi.Component.get_accessible_at_point(component, x, y, Atspi.CoordType.SCREEN)
        if next_hit is None and toolkit == "gtk" and hit.get_role_name() == "scroll pane":
            next_hit = gtk_viewport_hit(hit, x, y)
            scrolled = True
        if next_hit is None or next_hit == hit:
            break
        hit = next_hit
    else:
        raise Fail("target_occluded", "The accessibility hit could not be resolved.")

    if scrolled and (not has_state(hit, Atspi.StateType.SHOWING) or
                     not Atspi.Component.contains(hit.get_component_iface(), x, y, Atspi.CoordType.SCREEN)):
        raise Fail("target_occluded", "The scrolled control is no longer visible at this point.")
    matches_target = target is None
    hit_path = []
    secure = False
    for _ in range(MAX_DEPTH + 1):
        if hit is None:
            break
        matches_target = matches_target or hit == target
        if hit == native_window:
            if matches_target:
                if secure:
                    raise Fail("sensitive_field", "Ask the user to handle this protected control.")
                return hit_path
            break
        hit_path.append(hit)
        secure = secure or is_secure(hit)
        hit = guard(hit.get_parent)
    raise Fail("target_occluded", "AT-SPI could not verify the click target at this point.")


def move_to_target(app, x, y, position):
    if check_foreground(app, x, y) != position:
        raise Fail("input_busy", "The pointer moved while checking the target. No input was sent.")
    xdotool("mousemove", x, y)


def click_pointer(app, x, y, buttons, node):
    position = check_foreground(app, x, y)
    original = check_click_hit(x, y, node)
    move_to_target(app, x, y, position)
    for step, button in enumerate(buttons):
        try:
            current = check_click_hit(x, y, node)
            # Hover can replace a button. Only scrolling deliberately
            # changes which rows lie beneath the pointer between ticks.
            if (not step or button in ("1", "3")) and current != original:
                raise Fail("target_occluded", "A different control appeared under the pointer.")
            check_foreground(app, x, y)
            check_pointer(x, y)
            xdotool("click", button)
        except Fail as error:
            if not step:
                raise
            raise Fail("input_unverified", "The gesture stopped after input began.") from error


def pick_window(app):
    if native_window is not None:
        return native_window
    wins = windows_of(app)
    if not wins:
        raise Fail("window_not_found", "The app has no accessible window. Ask the user to open or show one.")
    for w in wins:
        if has_state(w, Atspi.StateType.ACTIVE):
            return w
    return wins[0]


def reviewing_selection():
    return bool(native_request and native_request.get("native", {}).get("selectionScope") in ("review", "focused") and
                (native_request.get("op") == "snapshot" or
                 (native_request.get("op") == "readText" and native_request.get("selectionOnly") is True)))


def selection_count(el):
    iface = el.get_text_iface()
    return 0 if iface is None else Atspi.Text.get_n_selections(iface)


def review_index(nodes):
    selected = [i for i, node in enumerate(nodes, 1) if node.get("edit") and node["edit"][2]]
    if len(selected) == 1 and all(not n["focused"] or i == selected[0] for i, n in enumerate(nodes, 1)):
        return selected[0]
    return None


def visible_control(node, parent):
    # Qt mirrors an editor's focus on its unnamed viewport. Ignore only
    # that non-focusable leaf, never a sibling or another input control.
    el, role = node["el"], node["role"]
    if (toolkit == "qt" and role == "filler" and not node["label"] and node["focused"] and
            parent and parent["role"] == "text" and parent["focused"] and parent["editable"] and
            guard(lambda: el.get_parent() == parent["el"] and el.get_child_count() == 0 and
                  not el.get_state_set().contains(Atspi.StateType.FOCUSABLE) and el.get_text_iface() is None)):
        node["focused"] = False
    return role not in TRANSPARENT or node["label"] or node["secure"] or node["focused"]


def walk(win, max_nodes, stop_after=None):
    nodes = []
    state = {"truncated": False}
    review = reviewing_selection()
    focused_only = review and native_request["native"]["selectionScope"] == "focused"
    checked_field = False
    # Some controls have thousands of children or transparent groups. Bound
    # raw work separately from the element count printed in the semantic tree.
    remaining = max(600, max_nodes * 4)

    def visit(el, depth, nesting, parent=None):
        nonlocal remaining, checked_field
        if len(nodes) >= max_nodes or remaining <= 0:
            state["truncated"] = True
            return False
        remaining -= 1
        if remaining % 16 == 0:
            check_control()
        if el is None or nesting > MAX_DEPTH:
            state["truncated"] = True
            return True
        node = guard(lambda: control_info(el))
        if node is None:
            state["truncated"] = True
            return True
        role, secure = node["role"], node["secure"]
        shown = visible_control(node, parent)
        text, partial, edit = "", False, None
        # The path to an indexed action depends on names and state only.
        # Never read the contents of other editors to locate a button.
        inspect_value = (not focused_only or node["focused"]) and (stop_after is None or (shown and len(nodes) + 1 == stop_after))
        if inspect_value and native_request and not secure and role in EDIT_FIELDS:
            # The picker can open after an editor loses focus. Check ranges
            # first and spend the document budget on just one selected field.
            if review:
                count = guard(lambda: selection_count(el))
                if type(count) is not int or count not in (0, 1) or (count and checked_field):
                    state["truncated"] = True
                    return False
                if count:
                    checked_field = True
                    text, partial, edit = edit_state(el, True)
                    if not edit or not edit[2]:
                        state["truncated"] = True
                        return False
            else:
                text, partial, edit = edit_state(el, node["focused"] and not checked_field)
                checked_field = checked_field or node["focused"]
            node["long_selection"] = bool(edit and edit[2] and len(text.encode("utf-16-le")) > EDIT_GUARD_LIMIT * 2)
        elif inspect_value and not review and not secure and role in VALUE_ROLES:
            text, partial = text_preview(el)
        if text is None:
            state["truncated"] = True
            text = ""
        # Flatten the full bounded read before clipping. Hundreds of line
        # breaks can collapse to one space, hiding a meaningful suffix.
        text = clip(text, 100)
        child_depth = depth
        if shown:
            node.update(text=text, partial=partial, depth=depth, edit=edit, parent=parent)
            nodes.append(node)
            if len(nodes) == stop_after:
                state["truncated"] = True
                return False
            child_depth = depth + 1
            if native_request and nesting > 0:
                parent = nodes[-1]
        if secure:
            return True
        count = guard(lambda: el.get_child_count())
        if type(count) is not int or count < 0:
            state["truncated"] = True
            return True
        for index in range(count):
            if not visit(guard(lambda: el.get_child_at_index(index)), child_depth, nesting + 1, parent):
                return False
        return True

    visit(win, 0, 0)
    return nodes, state["truncated"]


def render(node, index, base):
    parts = ["\t" * (node["depth"] - base) + str(index), node["role"].replace(" ", "") or "Unknown"]
    if reviewing_selection():
        return " ".join(parts) + (" (focused)" if node["focused"] else "")
    if node["label"]:
        parts.append(json.dumps(clip(node["label"], 100), ensure_ascii=False))
    if node["secure"]:
        parts.append("(secure)")
    else:
        if node.get("state"):
            parts.append("(" + node["state"] + ")")
        if node["text"] and node.get("state") not in ("checked", "unchecked", "mixed"):
            parts.append("value=" + json.dumps(node["text"], ensure_ascii=False))
            if node.get("partial"):
                parts.append("(value truncated)")
        if node.get("editable"):
            parts.append("(editable)")
        if node.get("edit") and node["edit"][2]:
            parts.append("(text selected)")
    if not node["enabled"]:
        parts.append("(disabled)")
    if node["focused"]:
        parts.append("(focused)")
    if node["selected"]:
        parts.append("(selected)")
    return " ".join(parts)


def snapshot(app, max_nodes, root_index=None, after_action=False):
    win = pick_window(app)
    frame = (check_layout(app, after_action) if native_request else frame_of(win)) or {"x": 0, "y": 0, "width": 0, "height": 0}
    display = x11_display_ref(app, win) if native_request and native_xid else None
    title = name_of(win)
    nodes, truncated = walk(win, max_nodes)
    start, end = 0, len(nodes)
    if root_index is not None:
        if root_index < 1 or root_index > len(nodes):
            raise Fail("element_not_found", "Element %d is not in the current window. Take a fresh snapshot." % root_index)
        start = root_index - 1
        if native_request:
            check_node(nodes[start], native_request["native"].get("elements", {}).get(str(root_index)))
        end = start + 1
        while end < len(nodes) and nodes[end]["depth"] > nodes[start]["depth"]:
            end += 1
    lines, focused = [], None
    for i in range(start, end):
        lines.append(render(nodes[i], i + 1, nodes[start]["depth"]))
        if nodes[i]["focused"]:
            focused = i + 1
    info = app_info(app)
    header = ["App: %s (pid %d)" % (clip(info["name"], 120), info["pid"]),
              "Window: %s at (%d, %d) size %dx%d points; click coordinates are window-local." % (json.dumps(clip(title, 120), ensure_ascii=False), frame["x"], frame["y"], frame["width"], frame["height"])]
    footer = "%d elements%s." % (end - start, " (snapshot incomplete. Retry for unreadable controls or raise maxNodes for a larger tree)" if truncated else "")
    result = {"id": "%d:%d" % (info["pid"], int(time.time() * 1000)), "app": info,
            "window": {"title": title, "key": "window", "frame": frame},
            "treeText": "\n".join(header) + "\n\n" + "\n".join(lines) + "\n\n" + footer,
            "elementCount": end - start, "focusedElementIndex": focused, "truncated": truncated}
    if native_request:
        if reviewing_selection():
            selected = None if truncated else review_index(nodes)
            result["selectionElementIndex"] = selected
            elements = [node_token(node) if selected == i else None for i, node in enumerate(nodes, 1)]
        else:
            elements = [node_token(node) for node in nodes]
        guard(lambda: win.clear_cache())
        if check_layout(app, after_action) != frame or name_of(win) != title or (native_xid and x11_display_ref(app, win) != display):
            raise Fail("stale_observation", "The window changed while it was being read.")
        result["window"]["key"] = native_request["app"]["id"]
        result["elements"] = elements
        if display is not None:
            result["display"] = display
    return result


def node_at(app, index, max_nodes):
    # An indexed action revalidates its own target. A field read can also
    # need proof that no later sibling claims the focus or a selection.
    stop = index if native_request and native_request.get("op") != "readText" else None
    nodes, truncated = walk(pick_window(app), max(max_nodes, index), stop)
    review = reviewing_selection()
    if review and (truncated or review_index(nodes) != index):
        raise Fail("stale_observation", "Could not confirm a single selected field.")
    if index < 1 or index > len(nodes):
        raise Fail("element_not_found", "Element %d is not in the current window. Take a fresh snapshot." % index)
    node = nodes[index - 1]
    if native_request:
        # The second walk may have lost a sibling or acquired another
        # selection or focus claim since discovery.
        if native_request.get("op") == "readText" and (native_request["native"].get("focused") or
                (not review and native_request.get("selectionOnly") and node.get("long_selection"))):
            if truncated or not node["focused"] or sum(n["focused"] for n in nodes) != 1:
                raise Fail("focus_changed", "Could not confirm a single focused field.")
        node["expected"] = native_request["native"].get("elements", {}).get(str(index))
        check_node(node, node["expected"])
        check_layout(app)
    return node


SECONDARY_ACTIONS = ("click", "press", "activate", "toggle", "select", "increment", "decrement")


def do_action(app, node, index, wanted, secondary=False):
    iface = guard(lambda: node["el"].get_action_iface())
    count = guard(lambda: Atspi.Action.get_n_actions(iface), 0) if iface is not None else 0
    if count > 64:
        raise Fail("action_not_supported", "This control exposes too many accessibility actions to check.")
    names = [guard(lambda: Atspi.Action.get_action_name(iface, i), "").lower() for i in range(count)]
    name = next((name for name in wanted if name in names), None)
    if name is None:
        if not secondary:
            return False
        available = [n for n in names if n and (not native_request or n in SECONDARY_ACTIONS)]
        raise Fail("action_not_supported", "Element %d supports these actions: %s." % (index, ", ".join(available) or "none"))
    i = names.index(name)
    if native_request:
        # AT-SPI invokes a numeric slot. Action lookup can block while the
        # app changes the selected document, the control, or its action list.
        check_layout(app)
        if names.count(name) != 1 or guard(lambda: Atspi.Action.get_action_name(iface, i), "").lower() != name:
            raise Fail("stale_observation", "Could not confirm the accessibility action. Take a fresh snapshot.")
        check_node(node, native_request["native"].get("elements", {}).get(str(index)))
    # D-Bus can time out even after delivery. Never try a second path after dispatch.
    applied = bool(Atspi.Action.do_action(iface, i))
    if native_request and not applied:
        raise Fail("input_unverified", "The app did not confirm the action.")
    return applied


def xdotool(*args):
    if not shutil.which("xdotool"):
        raise Fail("unsupported_capability", "xdotool is required for pointer and key input. Install it (X11 only).")
    if session_type() != "x11":
        raise Fail("background_unavailable", "Synthetic pointer and key input is blocked on Wayland. Use element actions (click, set value, type into an element).")
    # A takeover can arrive during the hit test. Always release a held drag.
    if args[0] != "mouseup":
        check_control()
        if native_request and args[0] == "key":
            check_pointer(None, None)
    try:
        command = subprocess.run(["xdotool"] + [str(a) for a in args], capture_output=True, timeout=3)
        if command.returncode == 0:
            return
    except subprocess.TimeoutExpired:
        # The server may already have acted. Never issue a second press.
        pass
    if native_request and args[0] in ("mousedown", "click") and str(args[1]) in ("1", "3"):
        # A failed mouse-down can precede the drag's try/finally. Only
        # release the button this command attempted to press.
        state = get_x11().pointer_state()
        if state is None or state[2] & (1 << (7 + int(args[1]))):
            xdotool("mouseup", args[1])
    if args[0] in ("key", "click", "mousedown", "mouseup"):
        raise Fail("input_unverified", "The X server did not confirm input.")
    raise Fail("background_unavailable", "The X server declined this input.")


def center(app, target, max_nodes):
    if target["kind"] == "point":
        f = frame_of(pick_window(app))
        if not f:
            raise Fail("window_not_found", "Could not read the window frame.")
        index = native_request and native_request["native"].get("imageElementIndex")
        node = node_at(app, index, max_nodes) if index else None
        return int(f["x"] + target["x"]), int(f["y"] + target["y"]), node
    return element_center(node_at(app, target["index"], max_nodes), target["index"])


def element_center(node, index):
    f = frame_of(node["el"])
    if not f or f["width"] <= 0 or f["height"] <= 0:
        raise Fail("element_not_clickable", "Element %d has no on-screen frame." % index)
    return int(f["x"] + f["width"] / 2), int(f["y"] + f["height"] / 2), node


def focus(app):
    pid = app_info(app)["pid"]
    if shutil.which("xdotool") and pid:
        subprocess.run(["xdotool", "search", "--pid", str(pid), "windowactivate"], check=False, timeout=10)
        time.sleep(0.2)


def do_click(app, req):
    right = req.get("button") == "right"
    if req["target"]["kind"] == "element":
        node = node_at(app, req["target"]["index"], req["maxNodes"])
        if native_request and node["secure"]:
            raise Fail("sensitive_field", "Ask the user to handle this protected control.")
        if not node["enabled"]:
            raise Fail("element_not_enabled", "Element %d is disabled. Nothing was sent." % req["target"]["index"])
        if not req["foreground"] and not right and req["clickCount"] == 1 and do_action(
                app, node, req["target"]["index"], ("click", "press", "activate", "jump", "select", "toggle")):
            return {"path": "accessibility", "delivery": "background", "detail": "activated " + render(node, req["target"]["index"], node["depth"])}
        # Reuse the bound element. Each hit test checks its live identity
        # again after overlap discovery, without walking the tree twice.
        x, y, node = element_center(node, req["target"]["index"])
    else:
        x, y, node = center(app, req["target"], req["maxNodes"])
    if native_request:
        click_pointer(app, x, y, ["3" if right else "1"] * req["clickCount"], node)
    else:
        focus(app)
        xdotool("mousemove", x, y)
        xdotool("click", "--repeat", req["clickCount"], "3" if right else "1")
    return {"path": "synthetic", "delivery": "foreground", "detail": ("right-clicked" if right else "clicked") + " with the real pointer"}


def read_complete_text(iface, limit=EDIT_GUARD_LIMIT, allow_selection=False):
    if iface is None:
        return None
    count = Atspi.Text.get_character_count(iface)
    if type(count) is not int or count < 0:
        return None
    # Avoid pulling large documents over D-Bus to inspect an ordinary
    # preview. The extra budget serves a single verified selection only.
    if count <= limit or (allow_selection and count <= SELECTION_FIELD_LIMIT and
                          Atspi.Text.get_n_selections(iface) == 1):
        value = Atspi.Text.get_text(iface, 0, count)
        if (value is not None and text_length(value) == count and
                (count <= limit or len(value.encode("utf-16-le")) <= SELECTION_FIELD_LIMIT * 2) and
                Atspi.Text.get_character_count(iface) == count):
            return value
    return None


def check_edit_target(app, node):
    if not native_request:
        return
    # Fetching the EditableText interface, caret or value can cross D-Bus.
    # The document and field still have to match after those calls return.
    check_layout(app)
    index = native_request.get("elementIndex")
    expected = native_request["native"]
    current = check_node(node, expected.get("focused") if index is None else expected.get("elements", {}).get(str(index)))
    if index is None and not has_state(node["el"], Atspi.StateType.FOCUSED):
        raise Fail("focus_changed", "The text field no longer has focus.")
    check_control()
    return current


def field_matches(node, expected):
    def readback():
        el = node["el"]
        # A successful write may have replaced or protected the field. Never
        # read the new contents until its identity has been checked again.
        if native_request:
            check_control()
            el.clear_cache()
            if control_identity(el) != (node["role"], node["label"], False):
                return False
        return read_complete_text(el.get_text_iface(), text_length(expected)) == expected
    return guard(readback, False)


def read_field_text(app, req):
    if "selectionOnly" in req and type(req["selectionOnly"]) is not bool:
        raise Fail("invalid_argument", "Use a boolean for selectionOnly.")
    index = req["elementIndex"]
    expected = req.get("native", {})
    if (not app or type(index) is not int or index < 1 or not expected.get("frame") or
            not isinstance(expected.get("title"), str) or
            not expected.get("elements", {}).get(str(index))):
        raise Fail("stale_observation", "Read the field from a fresh attached window snapshot.")
    if expected.get("selectionScope") == "focused" and expected.get("focused") != expected["elements"][str(index)]:
        raise Fail("focus_changed", "The focused field no longer matches the selection.")
    node = node_at(app, index, req["maxNodes"])
    if node["secure"]:
        raise Fail("sensitive_field", "Protected fields cannot be read.")
    if node["role"] not in EDIT_FIELDS or not node.get("edit"):
        raise Fail("unsupported_capability", "Choose a text field with a complete, readable value.")
    # Keep the value and selection paired with their verified digest. Do not
    # read the widget again after checking it or fall back to a clipped preview.
    current = check_edit_target(app, node)
    value = current["value"]
    if expected.get("focused") and (expected["focused"] != expected["elements"][str(index)] or not current["focused"]):
        raise Fail("focus_changed", "The selected field lost focus. No text was returned.")
    units = len(value.encode("utf-16-le")) // 2
    large = units > EDIT_GUARD_LIMIT
    require_focus = expected.get("focused") or expected.get("selectionScope") == "focused" or (large and not reviewing_selection())
    if not current.get("edit") or "\x00" in value or (large and not req.get("selectionOnly")):
        raise Fail("unsupported_capability", "Whole-field reads require complete text of up to 10,000 UTF-16 units.")
    result = {"value": value}
    selection = current["edit"][2]
    if selection:
        # edit_position normalizes native offsets into Python string indexes.
        result["selection"] = {key: len(value[:offset].encode("utf-16-le")) // 2
                               for key, offset in zip(("start", "end"), selection)}
    if req.get("selectionOnly"):
        if not selection or units > SELECTION_FIELD_LIMIT:
            raise Fail("unsupported_capability", "Choose one selection of up to 10,000 UTF-16 units.")
        if result["selection"]["end"] - result["selection"]["start"] > EDIT_GUARD_LIMIT:
            raise Fail("selection_too_long", "Select a shorter passage.")
        if require_focus and not current["focused"]:
            raise Fail("focus_changed", "The selected field lost focus.")
        result = {"selectedText": value[selection[0]:selection[1]], "fieldLength": units,
                  "selection": result["selection"]}
    check_layout(app)
    # Value and range queries can block across D-Bus. Revalidate the
    # container, live protection and focus after the last text read,
    # without asking a possibly replaced field for its contents.
    container = container_digest(node.get("parent"), live=True)
    live = live_control(node["el"])
    if live["secure"]:
        raise Fail("sensitive_field", "The field became protected.")
    if require_focus and not live["focused"]:
        raise Fail("focus_changed", "The selected field lost focus.")
    live["edit"] = current["edit"]
    if control_token(live, container) != expected["elements"][str(index)]:
        raise Fail("stale_observation", "The field changed during the read.")
    check_control()
    return result


def insert_text(app, node, text):
    iface = guard(lambda: node["el"].get_editable_text_iface())
    if iface is None:
        return None
    selection = None
    if native_request:
        current = check_edit_target(app, node)
        before = current["value"]
        _, caret, selection = current["edit"]
        if selection is not None and not current["single_line"]:
            raise Fail("value_not_settable", "Ask the user to replace the selection in this editor.")
        if not selection and caret < 0:
            if before:
                raise Fail("value_not_settable", "The field did not provide a caret position.")
            caret = 0
    else:
        text_iface = guard(lambda: node["el"].get_text_iface())
        caret = guard(lambda: Atspi.Text.get_caret_offset(text_iface), -1) if text_iface else -1
        if caret < 0:
            caret = guard(lambda: Atspi.Text.get_character_count(text_iface), 0) if text_iface else 0
        before = guard(lambda: read_complete_text(text_iface))
        if before is not None:
            caret = text_index(before, caret)
    if selection:
        # AT-SPI InsertText does not replace a selection. Use a single
        # guarded write so interruption cannot leave only the deletion.
        start, end = selection
        expected = before[:start] + text + before[end:]
        if not Atspi.EditableText.set_text_contents(iface, expected):
            return None
    else:
        if native_request and not toolkit and not text.isascii():
            raise Fail("value_not_settable", "The editor's text encoding could not be checked. No text was sent.")
        expected = before[:caret] + text + before[caret:] if before is not None and 0 <= caret <= len(before) else None
        position = text_length(before[:caret]) if toolkit == "qt" and before is not None else caret
        length = text_length(text) if toolkit == "qt" else len(text.encode("utf-8"))
        if not Atspi.EditableText.insert_text(iface, position, text, length):
            return None
    return "verified" if expected is not None and field_matches(node, expected) else "unverified"


def keyboard_focus(app):
    # The displayed page can end before a second focus claim. Check the
    # bounded window once, independently of how much the agent requested.
    nodes, truncated = walk(pick_window(app), CONTROL_SCAN_LIMIT)
    focused = [n for n in nodes if n["focused"]]
    if truncated or len(focused) != 1:
        raise Fail("focus_unconfirmed", "Could not confirm one focused control in the window. No input was sent.")
    return focused[0]


def do_type(app, req):
    if req.get("elementIndex") is not None:
        node = node_at(app, req["elementIndex"], req["maxNodes"])
    elif native_request:
        node = keyboard_focus(app)
        check_node(node, native_request["native"].get("focused"))
        check_layout(app)
    else:
        nodes, _ = walk(pick_window(app), req["maxNodes"])
        focused = [n for n in nodes if n["focused"]]
        if not focused:
            raise Fail("element_not_found", "No text field has focus in that app. Click a field first, or pass elementIndex.")
        node = focused[0]
    if node["secure"]:
        raise Fail("sensitive_field", "Refusing to type into a password or other secret field. Ask the user to enter it themselves.")
    if not node["enabled"]:
        raise Fail("element_not_enabled", "That field is disabled.")
    verification = insert_text(app, node, req["text"])
    if verification is not None:
        return {"path": "accessibility", "delivery": "background", "detail": "inserted text through the editable-text interface",
                "verification": {"state": verification, "detail": "the field reads back the expected insertion" if verification == "verified" else "the field did not provide exact readback of the insertion; check the tree"}}
    if req.get("elementIndex") is not None:
        raise Fail("value_not_settable", "That element does not accept text through accessibility. Click it, then call computer_type without elementIndex.")
    if native_request:
        raise Fail("background_unavailable", "This field needs direct keyboard input. Ask the user to type it.")
    focus(app)
    xdotool("type", "--delay", 5, "--", req["text"])
    return {"path": "synthetic", "delivery": "foreground", "detail": "typed with the keyboard; the window was raised", "verification": {"state": "unverified", "detail": "keystrokes are not read back"}}


def do_set_value(app, req):
    node = node_at(app, req["elementIndex"], req["maxNodes"])
    if node["secure"]:
        raise Fail("sensitive_field", "Refusing to write a password or other secret field. Ask the user to enter it themselves.")
    if not node["enabled"]:
        raise Fail("element_not_enabled", "Element %d is disabled." % req["elementIndex"])
    iface = guard(lambda: node["el"].get_editable_text_iface())
    check_edit_target(app, node)
    if iface is None or not Atspi.EditableText.set_text_contents(iface, req["value"]):
        raise Fail("value_not_settable", "Element %d does not accept a value. Use computer_type or another action." % req["elementIndex"])
    # A missing text interface is not an empty value. A clipped prefix also
    # cannot verify a whole-field replacement.
    ok = field_matches(node, req["value"])
    return {"path": "accessibility", "delivery": "background", "detail": "set the value of element %d" % req["elementIndex"],
            "verification": {"state": "verified" if ok else "unverified", "detail": "the element reads back the new value" if ok else "the field did not provide exact readback of the requested value"}}


def do_secondary(app, req):
    node = node_at(app, req["elementIndex"], req["maxNodes"])
    if not node["enabled"]:
        raise Fail("element_not_enabled", "That control is disabled.")
    if native_request and node["secure"]:
        raise Fail("sensitive_field", "Ask the user to handle this protected control.")
    if native_request and req["action"].lower() not in SECONDARY_ACTIONS:
        raise Fail("background_unavailable", "This action may change focus. Ask the user to take control.")
    if not do_action(app, node, req["elementIndex"], (req["action"].lower(),), secondary=True):
        raise Fail("action_not_supported", "The app refused " + req["action"] + ".")
    return {"path": "accessibility", "delivery": "background", "detail": "performed " + req["action"] + " on " + render(node, req["elementIndex"], node["depth"])}


def do_key(app, req):
    key = req["key"]
    if not native_request and key.get("insertsText"):
        nodes, _ = walk(pick_window(app), req["maxNodes"])
        if any(n["focused"] and n["secure"] for n in nodes):
            raise Fail("sensitive_field", "Refusing to send text-producing keys to a password or other secret field. Ask the user to enter it themselves.")
    if native_request:
        focused = keyboard_focus(app)
        if focused["secure"]:
            raise Fail("sensitive_field", "The focused control is unavailable or protected.")
        check_foreground(app)
        check_node(focused, native_request["native"].get("focused"))
        if not has_state(focused["el"], Atspi.StateType.FOCUSED):
            raise Fail("focus_changed", "The focused control changed before keyboard input.")
        target = get_x11().keyboard_target(native_xid, app_info(app)["pid"])
        if not target:
            raise Fail("focus_changed", "Could not confirm keyboard focus inside the selected window.")
    else:
        focus(app)
    chord = "+".join([XMODS[m] for m in key["modifiers"]] + [XKEYS.get(key["name"], key["name"])])
    if native_request:
        xdotool("key", "--window", target, chord)
    else:
        xdotool("key", chord)
    return {"path": "synthetic", "delivery": "foreground", "detail": "sent " + key["label"] + " to the selected window"}


def do_scroll(app, req):
    x, y, node = center(app, req["target"], req["maxNodes"])
    if not native_request:
        focus(app)
        xdotool("mousemove", x, y)
    buttons = []
    if req["dy"] != 0:
        buttons.append(("4" if req["dy"] > 0 else "5", abs(req["dy"])))
    if req["dx"] != 0:
        buttons.append(("6" if req["dx"] > 0 else "7", abs(req["dx"])))
    if native_request:
        # Keep both axes in one gesture. Never reposition over user input
        # between axes or report a pre-input refusal after the first tick.
        click_pointer(app, x, y, [button for button, count in buttons for _ in range(count)], node)
    else:
        for button, count in buttons:
            xdotool("click", "--repeat", count, button)
    return {"path": "synthetic", "delivery": "foreground", "detail": "scrolled with the real pointer"}


def do_drag(app, req):
    fx, fy, source = center(app, req["from"], req["maxNodes"])
    tx, ty, destination = center(app, req["to"], req["maxNodes"])
    if native_request:
        position = check_foreground(app, tx, ty)
        end_hit = check_click_hit(tx, ty, destination)
        start_hit = check_click_hit(fx, fy, source)
        move_to_target(app, fx, fy, position)
        if check_click_hit(fx, fy, source) != start_hit:
            raise Fail("target_occluded", "The drag source changed under the pointer.")
        check_foreground(app, fx, fy)
        check_pointer(fx, fy)
        last = (fx, fy)
        xdotool("mousedown", 1)
        try:
            for i in range(1, 9):
                x, y = fx + (tx - fx) * i // 8, fy + (ty - fy) * i // 8
                if i == 8 and check_click_hit(x, y, destination) != end_hit:
                    raise Fail("target_occluded", "The drag destination changed.")
                check_foreground(app, x, y, True)
                check_pointer(*last, True)
                xdotool("mousemove", x, y)
                last = (x, y)
        except Fail as error:
            raise Fail("input_unverified", "The drag stopped after mouse-down.") from error
        finally:
            xdotool("mouseup", 1)
    else:
        focus(app)
        xdotool("mousemove", fx, fy, "mousedown", 1, "mousemove", (fx + tx) // 2, (fy + ty) // 2, "mousemove", tx, ty, "mouseup", 1)
    return {"path": "synthetic", "delivery": "foreground", "detail": "dragged with the real pointer"}


def x11_capture_target(server, window, frame):
    if server.frame(window) == frame:
        return window
    # Some toolkits report the outer window manager frame through AT-SPI.
    anchor = server.window_anchor(window)
    if not anchor or server.frame(anchor) != frame:
        return None
    clients = server.property32(server.root, "_NET_CLIENT_LIST_STACKING")
    if [client for client in clients if server.window_anchor(client) == anchor] == [window]:
        return anchor
    return None


def check_capture_protections(win, control_index=None):
    incomplete = "AT-SPI could not check the entire window for protected fields."
    # Count the raw tree, including containers omitted from the semantic view.
    remaining = CONTROL_SCAN_LIMIT
    pending = [(win, 0, None)]
    position, target = 0, None
    try:
        # Each pass must inspect current metadata. The semantic tree tolerates unreadable branches.
        win.clear_cache()
        while pending:
            el, depth, parent = pending.pop()
            remaining -= 1
            if remaining % 16 == 0:
                check_control()
            if el is None or depth > MAX_DEPTH:
                raise Fail("screenshot_failed", incomplete)
            states = el.get_state_set()
            if states is None or states.contains(Atspi.StateType.DEFUNCT):
                raise Fail("screenshot_failed", incomplete)
            identity = control_identity(el, require_known=True)
            if identity is None:
                raise Fail("screenshot_failed", incomplete)
            if identity[2]:
                raise Fail("sensitive_field", "Ask the user to finish the protected step before capturing this window.")
            # Locate a crop in the same preorder as the semantic tree. A
            # close-up never needs the values of unrelated fields. Always
            # finish the raw protection scan, even after finding the target.
            if control_index is not None and target is None:
                node = describe_control(el, identity, states)
                if visible_control(node, parent):
                    node["parent"] = parent
                    position += 1
                    if position == control_index:
                        target = node
                    if depth > 0:
                        parent = node
            kids = checked_children(el, remaining - len(pending))
            if depth == 0 and not kids:
                raise Fail("screenshot_failed", incomplete)
            pending.extend((child, depth + 1, parent) for child in kids)
        return target
    except Fail:
        raise
    except Exception as error:
        raise Fail("screenshot_failed", incomplete) from error


def check_x11_capture_scope(app, server, frame, target, req):
    if check_layout(app) != frame:
        raise Fail("stale_observation", "The selected X11 capture surface changed.")
    index = req.get("elementIndex")
    node = check_capture_protections(native_window, index)
    control_frame = screenshot_control_frame(node, index) if index is not None else None
    if check_layout(app) != frame or x11_capture_target(server, native_xid, frame) != target:
        raise Fail("stale_observation", "The selected X11 capture surface changed.")
    return control_frame


def screenshot_control_frame(node, index):
    if not node:
        raise Fail("stale_observation", "The selected control is no longer in the window.")
    if node["secure"]:
        raise Fail("sensitive_field", "Ask the user to finish the protected step.")
    expected = native_request["native"].get("elements", {}).get(str(index))
    # Check the path and role before reading a potential replacement editor.
    if not expected or guard(lambda: json.loads(expected)[:2]) != [path_of(node["el"]), node["role"]]:
        raise Fail("stale_observation", "The selected control changed.")
    check_node(node, expected)
    frame = frame_of(node["el"])
    if not frame or frame["width"] <= 0 or frame["height"] <= 0:
        raise Fail("stale_observation", "The selected control has no visible bounds.")
    return frame


def do_screenshot(app, req):
    if native_request:
        frame = check_layout(app)
        if not native_xid:
            raise Fail("unsupported_capability", "This session cannot capture the exact selected window.")
        server = get_x11()
        target = x11_capture_target(server, native_xid, frame)
        if target is None:
            raise Fail("screenshot_failed", "The X11 capture and accessibility coordinates do not match for the selected window.")
        control_frame = check_x11_capture_scope(app, server, frame, target, req)
        png = server.capture(target, frame)
        if check_x11_capture_scope(app, server, frame, target, req) != control_frame:
            raise Fail("stale_observation", "The selected control moved during capture.")
        with open(req["path"], "wb") as file:
            file.write(png)
        result = {"path": "synthetic", "delivery": "background", "detail": "captured the selected window's compositor surface"}
        if control_frame:
            result["controlFrame"] = control_frame
        return result
    f = frame_of(pick_window(app))
    if not f:
        raise Fail("window_not_found", "The app has no window to capture.")
    region = "%d,%d %dx%d" % (f["x"], f["y"], f["width"], f["height"])
    if shutil.which("grim") and os.environ.get("WAYLAND_DISPLAY"):
        cmd = ["grim", "-g", region, req["path"]]
    elif shutil.which("import"):
        cmd = ["import", "-window", "root", "-crop", "%dx%d+%d+%d" % (f["width"], f["height"], f["x"], f["y"]), req["path"]]
    elif shutil.which("scrot"):
        cmd = ["scrot", "-a", "%d,%d,%d,%d" % (f["x"], f["y"], f["width"], f["height"]), req["path"]]
    else:
        raise Fail("screenshot_failed", "Install grim (Wayland), ImageMagick import, or scrot to capture windows.")
    subprocess.run(cmd, check=False, timeout=15)
    if not os.path.exists(req["path"]):
        raise Fail("screenshot_failed", "The screenshot tool did not produce a file.")
    return {"path": "synthetic", "delivery": "background", "detail": "captured the window"}


def run(req):
    result = {"ok": True}
    op = req["op"]
    if op == "permissions":
        result["permissions"] = permissions()
        return result
    if op == "listWindows":
        result["permissions"] = permissions()
        result["windows"] = window_choices() if result["permissions"]["accessibility"] else []
        return result
    if Atspi is None:
        raise Fail("unsupported_capability", "Install python3-gi and gir1.2-atspi-2.0 for AT-SPI access.")
    selected = resolve_exact(req) if req.get("app", {}).get("kind") == "window" else None
    if op == "listApps":
        result["apps"] = [dict(app_info(a), active=False, hidden=False) for a in desktop_apps() if name_of(a)]
    elif op == "focusApp":
        app = selected or resolve_app(req["app"])
        reject_blocked(app)
        if selected:
            if session_type() != "x11" or not native_xid or x11_window(app, native_window) != native_xid:
                raise Fail("unsupported_capability", "Use the desktop window switcher to show this window.")
            xdotool("windowactivate", native_xid)
            server = get_x11()
            # The window manager applies the request asynchronously. Observe
            # the resulting focus without repeating the user's activation.
            for _ in range(20):
                check_control()
                if server.property32(server.root, "_NET_ACTIVE_WINDOW") == [native_xid]:
                    break
                time.sleep(0.02)
            check_layout(app)
            if server.property32(server.root, "_NET_ACTIVE_WINDOW") != [native_xid]:
                raise Fail("focus_changed", "Use the window switcher to show the selected window.")
        else:
            focus(app)
        result["app"] = app_info(app)
    elif op == "windowFrame":
        app = selected or resolve_app(req["app"])
        reject_blocked(app)
        result["app"] = app_info(app)
        result["frame"] = frame_of(pick_window(app))
        if selected:
            result["frontmost"] = frontmost_window(get_x11()) if session_type() == "x11" else None
    elif op == "snapshot":
        app = selected or resolve_app(req["app"])
        reject_blocked(app)
        result["snapshot"] = snapshot(app, req["maxNodes"], req.get("rootElementIndex"))
    elif op == "readText":
        try:
            result["fieldText"] = read_field_text(selected, req)
        except Fail:
            raise
        except Exception as error:
            raise Fail("accessibility_error", "The text field could not be read safely.") from error
    else:
        app = selected or resolve_app(req["app"])
        reject_blocked(app)
        handlers = {"click": do_click, "type": do_type, "key": do_key, "scroll": do_scroll, "drag": do_drag,
                    "setValue": do_set_value, "secondaryAction": do_secondary, "screenshot": do_screenshot}
        if op not in handlers:
            raise Fail("invalid_argument", "Unknown operation " + op)
        result["action"] = handlers[op](app, req)
        if op == "screenshot":
            return result
        if not selected:
            time.sleep(0.35)
        try:
            result["snapshot"] = snapshot(app, req.get("maxNodes", 400), after_action=bool(selected))
        except Exception:
            if not selected:
                raise
            # The action already ran and may have closed the window.
    return result


try:
    print(json.dumps(run(json.loads(os.environ["COMPUTER_USE_REQUEST"]))))
except Fail as failure:
    print(json.dumps({"ok": False, "code": failure.code, "message": failure.message}))
except Exception as error:
    print(json.dumps({"ok": False, "code": "accessibility_error", "message": str(error)}))
`;
