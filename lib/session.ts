import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { readSessionToken, SESSION_COOKIE } from "@/lib/auth";
import { ensureMigrated, q1 } from "@/lib/db";

export interface User {
  id: string;
  email: string;
}

export async function currentUser(): Promise<User | null> {
  const jar = await cookies();
  const userId = readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!userId) return null;
  await ensureMigrated();
  return q1<User>("select id, email from users where id = $1", [userId]);
}

/** Every page and action is owner-only. */
export async function requireOwner(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}
