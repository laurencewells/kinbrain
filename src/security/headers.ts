import type { MiddlewareHandler } from "hono";

/**
 * Defence-in-depth headers on every response: no framing (clickjacking), no
 * MIME sniffing, and no Referer leaks (calendar feed URLs carry secret tokens).
 */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "no-referrer");
  h.set("Strict-Transport-Security", "max-age=31536000");
  if (!h.has("Content-Security-Policy")) {
    h.set("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  }
};
