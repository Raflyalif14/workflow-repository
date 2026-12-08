import assert from "node:assert/strict";
import React, { isValidElement, type ReactNode } from "react";
import * as authHooks from "../components/auth/auth-provider";
import * as languageProvider from "../components/i18n/language-provider";
import * as userHooks from "../hooks/use-users";
import { UsersPageContent } from "../components/users/users-management-view";
import { UserTableRow } from "../components/users/user-table-row";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { setActiveLanguage, translate } from "../i18n";
import { ApiError } from "./api-client";
import type { User } from "@/types/user";

type Element = React.ReactElement<any>;
const elements = (node: ReactNode): Element[] => {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as Element;
  if (typeof el.type === "function") {
    try {
      return [el, ...elements((el.type as any)(el.props))];
    } catch {
      return [el, ...elements(el.props.children)];
    }
  }
  if (typeof el.type === "object" && el.type && typeof (el.type as any).render === "function") {
    try {
      return [el, ...elements((el.type as any).render(el.props, (el.props as any).ref))];
    } catch {
      return [el, ...elements(el.props.children)];
    }
  }
  return [el, ...elements(el.props.children)];
};

const textContent = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
    ? node.map(textContent).join("")
    : isValidElement(node)
    ? textContent((node.props as any).children)
    : "";

async function run() {
  const admin: User = {
    id: "admin-1",
    email: "admin@example.test",
    fullName: "Admin User",
    role: "SUPER_ADMIN",
    isActive: true,
    mustChangePassword: false,
    createdAt: "2026-01-01T00:00:00Z",
  };
  const member: User = {
    id: "user-2",
    email: "alip@example.test",
    fullName: "Alip",
    role: "SA",
    isActive: true,
    mustChangePassword: false,
    createdAt: "2026-01-02T00:00:00Z",
  };

  // 1. UserTableRow shows Reset Password action only for other users, never for self
  setActiveLanguage("id");
  const selfTree = elements(
    UserTableRow({
      user: admin,
      onEdit: () => {},
      onToggleStatus: () => {},
      onResetPassword: () => {},
      isCurrentUser: true,
    })
  );
  assert(
    !selfTree.some((el) => el.type === Button && el.props["aria-label"] === translate("userPage.resetPassword")),
    "Reset Password button must be hidden on Super Admin own row"
  );

  const otherTree = elements(
    UserTableRow({
      user: member,
      onEdit: () => {},
      onToggleStatus: () => {},
      onResetPassword: () => {},
      isCurrentUser: false,
    })
  );
  assert(
    otherTree.some((el) => el.type === Button && el.props["aria-label"] === translate("userPage.resetPassword")),
    "Reset Password button must render on other user rows"
  );

  // 2. UsersPageContent confirmation dialog + success/error alerts (EN & ID)
  const originals = {
    state: React.useState,
    auth: authHooks.useAuth,
    language: languageProvider.useLanguage,
    users: userHooks.useUsers,
    updateStatus: userHooks.useUpdateUserStatus,
    resetPassword: userHooks.useResetUserPassword,
  };

  let states: any[] = [];
  let si = 0;
  let resetCalls: string[] = [];
  let resetError: unknown = null;

  (React as any).useState = (initial: any) => {
    const i = si++;
    if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
    return [
      states[i],
      (next: any) => {
        states[i] = typeof next === "function" ? next(states[i]) : next;
      },
    ];
  };
  (authHooks as any).useAuth = () => ({ user: { id: admin.id, email: admin.email, role: "SUPER_ADMIN" } });
  (languageProvider as any).useLanguage = () => ({ locale: "id", t: translate });
  (userHooks as any).useUsers = () => ({
    data: {
      users: [admin, member],
      pagination: { page: 1, limit: 8, total: 2, totalPages: 1, hasNextPage: false, hasPrevPage: false },
    },
    isLoading: false,
    isError: false,
  });
  (userHooks as any).useUpdateUserStatus = () => ({ isPending: false, mutateAsync: async () => ({}) });
  (userHooks as any).useResetUserPassword = () => ({
    isPending: false,
    mutateAsync: async (id: string) => {
      resetCalls.push(id);
      if (resetError) throw resetError;
      return { user: member, emailSent: true };
    },
  });

  const renderPage = () => {
    si = 0;
    return elements(UsersPageContent());
  };

  try {
    for (const locale of ["en", "id"] as const) {
      setActiveLanguage(locale);
      states = [];
      resetCalls = [];
      resetError = null;

      let tree = renderPage();
      const resetBtns = tree.filter(
        (el) => el.type === Button && el.props["aria-label"] === translate("userPage.resetPassword")
      );
      assert.equal(resetBtns.length, 1, "Only non-self user rows expose Reset Password action");

      // Open confirmation dialog
      resetBtns[0].props.onClick();
      tree = renderPage();
      const confirmDialog = tree.find((el) => el.type === Dialog && el.props.open === true)!;
      assert(confirmDialog, "Reset password confirmation dialog opens");
      const dialogText = textContent(confirmDialog);
      assert(dialogText.includes(member.fullName) && dialogText.includes(member.email));
      assert(dialogText.includes(translate("userPage.confirmResetPasswordTitle")));

      // Confirm reset -> calls POST /users/:id/reset-password and renders success alert
      const confirmBtn = elements(confirmDialog).find(
        (el) => el.type === Button && textContent(el).includes(translate("userPage.confirmResetPasswordBtn"))
      )!;
      await confirmBtn.props.onClick();
      tree = renderPage();

      assert.deepEqual(resetCalls, [member.id]);
      const alert = tree.find((el) => el.props?.role === "alert")!;
      assert(textContent(alert).includes(translate("userPage.resetPasswordSuccess", { email: member.email })));

      // SMTP email failure error alert
      resetError = new ApiError(
        "Password was reset, but sending the temporary password email failed. Check SMTP settings and retry.",
        502
      );
      tree.find((el) => el.type === Button && el.props["aria-label"] === translate("userPage.resetPassword"))!.props.onClick();
      tree = renderPage();
      const openDialog = tree.find((el) => el.type === Dialog && el.props.open === true)!;
      await elements(openDialog)
        .find((el) => el.type === Button && textContent(el).includes(translate("userPage.confirmResetPasswordBtn")))!
        .props.onClick();
      tree = renderPage();
      assert(
        textContent(tree.find((el) => el.props?.role === "alert")!).includes(
          translate("userPage.resetPasswordEmailFailed")
        )
      );
    }

    console.log("PASS Frontend Reset Password row action, confirmation dialog, and alerts");
  } finally {
    React.useState = originals.state;
    (authHooks as any).useAuth = originals.auth;
    (languageProvider as any).useLanguage = originals.language;
    (userHooks as any).useUsers = originals.users;
    (userHooks as any).useUpdateUserStatus = originals.updateStatus;
    (userHooks as any).useResetUserPassword = originals.resetPassword;
    setActiveLanguage("en");
  }
}

void run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
