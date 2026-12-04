import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import {
  authenticateAdmin,
  authenticateTenant,
} from "../src/middleware/authenticateTenant";

const secret = "test-only-jwt-secret";
const tenantId = "10000000-0000-4000-8000-000000000001";
const userId = "10000000-0000-4000-8000-000000000002";
process.env.JWT_SECRET = secret;

function runAuthenticator(
  token: string | undefined,
  middleware = authenticateTenant,
  tenantHeader?: string,
) {
  let statusCode = 200;
  let responseBody: unknown;
  let nextCalled = false;
  const response = {
    locals: {},
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      responseBody = body;
      return this;
    },
  } as unknown as Response;
  const request = {
    header: (name: string) => {
      if (name.toLowerCase() === "authorization" && token) {
        return `Bearer ${token}`;
      }
      if (name.toLowerCase() === "x-tenant-id") return tenantHeader;
      return undefined;
    },
  } as unknown as Request;

  middleware(request, response, () => {
    nextCalled = true;
  });
  return {
    statusCode,
    responseBody,
    nextCalled,
    authenticatedUser: response.locals.authenticatedUser,
  };
}

function createToken(role: string, claims: Record<string, unknown> = {}) {
  return jwt.sign(
    { tenant_id: tenantId, role, ...claims },
    secret,
    { subject: userId, expiresIn: "1h" },
  );
}

test("attaches the authenticated tenant and user to the request context", () => {
  const result = runAuthenticator(
    createToken("despachante"),
    authenticateTenant,
    "20000000-0000-4000-8000-000000000001",
  );

  assert.equal(result.nextCalled, true);
  assert.deepEqual(result.authenticatedUser, {
    tenantId,
    userId,
    role: "despachante",
  });
});

test("rejects invalid tenant claims and roles outside the route policy", () => {
  const invalidTenant = createToken("admin", {
    tenant_id: "not-a-uuid",
  });
  const driverToken = createToken("chofer");

  assert.equal(runAuthenticator(invalidTenant).statusCode, 401);
  assert.equal(runAuthenticator(driverToken, authenticateAdmin).statusCode, 403);
});

test("rejects missing and malformed bearer tokens", () => {
  assert.equal(runAuthenticator(undefined).statusCode, 401);
  assert.equal(runAuthenticator("not-a-jwt").statusCode, 401);
});
