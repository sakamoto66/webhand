import { expect, test } from "vitest";
import { hostAllowed } from "../src/core/hosts.ts";

test("a host matches itself and its subdomains, and a port in the rule must match", () => {
  const allow = ["shop.test", "localhost:8080"];
  expect(hostAllowed("https://shop.test/cart?x=1", allow)).toBe(true);
  expect(hostAllowed("https://api.shop.test/", allow)).toBe(true);
  expect(hostAllowed("https://evilshop.test/", allow)).toBe(false);
  expect(hostAllowed("https://shop.test.evil.com/", allow)).toBe(false);
  expect(hostAllowed("http://localhost:8080/", allow)).toBe(true);
  expect(hostAllowed("http://localhost:9090/", allow)).toBe(false);
  expect(hostAllowed("about:blank", allow)).toBe(true);
  expect(hostAllowed("file:///etc/passwd", allow)).toBe(false);
  expect(hostAllowed("not a url", allow)).toBe(false);
});
