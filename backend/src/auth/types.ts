export interface AuthenticatedUser {
  tenantId: string;
  userId?: string;
  role: string;
}
