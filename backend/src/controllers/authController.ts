import bcrypt from "bcrypt";
import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import pool from "../config/db";

export const login: RequestHandler = async (req, res, next) => {
  const { email, password } = req.body ?? {};
  if (
    typeof email !== "string" ||
    email.trim().length > 255 ||
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > 1024
  ) {
    res.status(400).json({ error: "Ingresá un correo y contraseña válidos." });
    return;
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    next(new Error("JWT_SECRET no está configurado."));
    return;
  }

  try {
    const result = await pool.query<{
      id: string;
      tenant_id: string;
      full_name: string;
      password_hash: string;
      role: string;
      roles: string[];
      is_active: boolean;
    }>(
      `SELECT id, tenant_id, full_name, password_hash, role, roles, is_active
       FROM users
       WHERE lower(email) = lower($1)`,
      [email.trim()],
    );
    const user = result.rows[0];
    if (
      !user ||
      !user.is_active ||
      !(await bcrypt.compare(password, user.password_hash))
    ) {
      res.status(401).json({ error: "Correo o contraseña incorrectos." });
      return;
    }

    const roles = Array.from(new Set([user.role, ...(user.roles ?? [])]));
    const token = jwt.sign(
      { tenant_id: user.tenant_id, roles, role: user.role },
      secret,
      { subject: user.id, expiresIn: "12h" },
    );
    res.status(200).json({
      token,
      expires_in_seconds: 43200,
      user: {
        id: user.id,
        tenant_id: user.tenant_id,
        full_name: user.full_name,
        role: user.role,
        roles,
      },
    });
  } catch (error) {
    next(error);
  }
};
