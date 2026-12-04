import type { AuthenticatedUser } from "../auth/types";

declare global {
  namespace Express {
    interface Locals {
      authenticatedUser?: AuthenticatedUser;
    }
  }
}

export {};
