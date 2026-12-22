import "../index.css";
import "./settings/extensions-settings.css";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { PublisherVerifiedBadge } from "./PublisherVerifiedBadge";

test("explains the publisher identity seal to assistive technology", async () => {
  await render(
    <div className="extensions-settings">
      <span>
        Example publisher <PublisherVerifiedBadge showLabel />
      </span>
      <p style={{ marginTop: 200 }}>Elsewhere on the page</p>
    </div>,
  );
  await expect
    .element(page.getByRole("img", { name: "Publisher identity checked by Tabs" }))
    .toBeVisible();
  await expect.element(page.getByText("Verified publisher", { exact: true }).first()).toBeVisible();
  const tooltip = page.getByText("Verified publisher", { exact: true }).last();
  // Browser files share one pointer, so an earlier file can leave it resting on the seal.
  await page.getByText("Elsewhere on the page").hover();
  await expect.element(tooltip).not.toBeVisible();
  await page.getByRole("img", { name: "Publisher identity checked by Tabs" }).hover();
  await expect.element(tooltip).toBeVisible();
});
