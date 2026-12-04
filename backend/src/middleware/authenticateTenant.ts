import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import type { AuthenticatedUser } from "../auth/types";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createTenantAuthenticator(allowedRoles: readonly string[]): RequestHandler {
  return (req, res, next) => {
    const authorization = req.header("authorization");
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const secret = process.env.JWT_SECRET;

    if (!token || !secret) {
      res.status(401).json({ error: "Se requiere autenticación." });
      return;
    }

    try {
      const payload = jwt.verify(token, secret);
      const tokenRoles =
        typeof payload !== "string" && Array.isArray(payload.roles) &&
          payload.roles.every((role: unknown) => typeof role === "string")
          ? payload.roles as string[]
          : [];
      if (
        typeof payload === "string" ||
        !("tenant_id" in payload) ||
        typeof payload.tenant_id !== "string" ||
        !uuidPattern.test(payload.tenant_id) ||
        (payload.roles !== undefined &&
          (!Array.isArray(payload.roles) ||
            !payload.roles.every((role: unknown) => typeof role === "string"))) ||
        (typeof payload.role !== "string" && tokenRoles.length === 0) ||
        (payload.sub !== undefined &&
          (typeof payload.sub !== "string" || !uuidPattern.test(payload.sub))) ||
        (payload.user_id !== undefined &&
          (typeof payload.user_id !== "string" || !uuidPattern.test(payload.user_id)))
      ) {
        res.status(401).json({ error: "El token no contiene datos de tenant válidos." });
        return;
      }

      const authorizedRole = allowedRoles.find(
        (role) => payload.role === role || tokenRoles.includes(role),
      );
      if (!authorizedRole) {
        res.status(403).json({ error: "No tenés permiso para realizar esta operación." });
        return;
      }

      const user: AuthenticatedUser = {
        tenantId: payload.tenant_id,
        userId:
          typeof payload.sub === "string"
            ? payload.sub
            : typeof payload.user_id === "string"
              ? payload.user_id
              : undefined,
        role: authorizedRole,
      };
      res.locals.authenticatedUser = user;
      next();
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) {
        res.status(401).json({ error: "El token de autenticación no es válido." });
        return;
      }
      next(error);
    }
  };
}

export const authenticateTenant = createTenantAuthenticator(["admin", "despachante"]);
export const authenticateAdmin = createTenantAuthenticator(["admin"]);
export const authenticateInspection = createTenantAuthenticator([
  "admin",
  "despachante",
  "operario_deposito",
]);
export const authenticateDriver = createTenantAuthenticator(["chofer"]);
