"use client";

import React from "react";
import { useLanguage } from "@/components/i18n/language-provider";
import { RoleGuard } from "@/components/auth/role-guard";
import { UsersPageContent } from "@/components/users/users-management-view";

export default function UsersPage() {
  useLanguage();
  return (
    <RoleGuard allowedRoles={["SUPER_ADMIN"]}>
      <UsersPageContent />
    </RoleGuard>
  );
}
