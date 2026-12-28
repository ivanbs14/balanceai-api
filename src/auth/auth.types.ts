export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  googleLinked: boolean;
  hasPassword: boolean;
};

export const AUTH_USER_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
  googleSub: true,
  password: true,
  sessionVersion: true,
} as const;

export function toAuthUser(user: {
  id: string;
  name: string;
  email: string;
  role: string;
  googleSub: string | null;
  password: string | null;
}): AuthUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    googleLinked: Boolean(user.googleSub),
    hasPassword: Boolean(user.password),
  };
}

export type AuthPayload = {
  userId: string;
  email: string;
  role: string;
  sessionVersion?: number;
};

export type SessionAccount = AuthUser & { sessionVersion: number };
