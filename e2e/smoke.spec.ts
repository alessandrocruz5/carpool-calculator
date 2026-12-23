import { test, expect } from "@playwright/test";

test("home page loads", async ({ page }) => {
  const response = await page.goto("/");
  // Unauthenticated visitors get redirected to /auth/login, so a 2xx/3xx
  // response chain is fine — we just want the app to be alive.
  expect(response, "navigation response").not.toBeNull();
  expect(response!.status(), "final response status").toBeLessThan(500);
  await expect(page).toHaveURL(/\/(auth\/login)?$/);
});

test("reset-password page explains an expired link when signed out", async ({ page }) => {
  const response = await page.goto("/auth/reset-password");
  expect(response!.status()).toBeLessThan(500);
  await expect(page).toHaveURL(/\/auth\/reset-password$/);
  await expect(page.getByRole("link", { name: "Request a new reset link" })).toBeVisible();
});

test("login offers a password reset", async ({ page }) => {
  await page.goto("/auth/login");
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();
});

test("recovery errors offer a new reset link", async ({ page }) => {
  await page.goto("/auth/error?error=expired&flow=recovery");
  await expect(page.getByRole("heading", { name: "That reset link has expired" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Request a new reset link" })).toHaveAttribute("href", "/auth/login?mode=reset");
});
