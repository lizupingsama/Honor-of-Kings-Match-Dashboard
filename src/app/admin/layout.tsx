import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { isAdminDeviceAuthorized } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function AdminLayout({ children }: { children: ReactNode }) {
  if (!(await isAdminDeviceAuthorized())) {
    notFound();
  }
  return children;
}
