"use client";

import { translate as translateI18n, translateStoredError, type TranslationKey } from "@/i18n";
import { useLanguage } from "@/components/i18n/language-provider";

import React, { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createUserFormSchema,
  updateUserFormSchema,
  CreateUserFormValues,
} from "@/schemas/user.schema";
import { useCreateUser, useUpdateUser } from "@/hooks/use-users";
import { ApiError } from "@/lib/api-client";
import { User } from "@/types/user";

const resolveUserFormErrorKey = (error: unknown, isEditing: boolean): TranslationKey => {
  if (error instanceof ApiError) {
    if (error.status === 409 || /already registered/i.test(error.message)) {
      return "userForm.emailDuplicate";
    }
    if (error.status === 400 && /internal company domain/i.test(error.message)) {
      return "userForm.domainNotAllowed";
    }
  }
  return isEditing ? "userForm.updateFailed" : "userForm.saveFailed";
};

interface UserFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userToEdit?: User | null;
  isCurrentUser?: boolean;
}

export function UserFormDialog({
  open,
  onOpenChange,
  userToEdit,
  isCurrentUser = false,
}: UserFormDialogProps) {
  useLanguage();
  const isEditing = !!userToEdit;
  const isSelf = isEditing && isCurrentUser;
  const createUserMutation = useCreateUser();
  const updateUserMutation = useUpdateUser();
  const [saveErrorKey, setSaveErrorKey] = useState<TranslationKey | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CreateUserFormValues>({
    resolver: zodResolver(isEditing ? (updateUserFormSchema as any) : createUserFormSchema),
    defaultValues: {
      email: "",
      fullName: "",
      role: "SA",
      isActive: true,
    },
  });

  useEffect(() => {
    setSaveErrorKey(null);
    if (userToEdit) {
      reset({
        email: userToEdit.email,
        fullName: userToEdit.fullName,
        role: userToEdit.role,
        isActive: userToEdit.isActive,
      });
    } else {
      reset({
        email: "",
        fullName: "",
        role: "SA",
        isActive: true,
      });
    }
  }, [userToEdit, reset, open]);

  const onSubmit = async (data: CreateUserFormValues) => {
    setSaveErrorKey(null);
    try {
      if (isEditing && userToEdit) {
        await updateUserMutation.mutateAsync({
          id: userToEdit.id,
          data: {
            fullName: data.fullName,
            role: isSelf ? userToEdit.role : data.role,
            isActive: isSelf ? true : data.isActive,
          },
        });
      } else {
        await createUserMutation.mutateAsync(data);
      }
      onOpenChange(false);
    } catch (error) {
      setSaveErrorKey(resolveUserFormErrorKey(error, isEditing));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogHeader>
        <DialogTitle>{translateI18n(isEditing ? "userForm.editTitle" : "userForm.createTitle")}</DialogTitle>
        <DialogDescription>
          {isEditing
            ? translateI18n("userForm.editHelp")
            : translateI18n("userForm.createHelp")}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {saveErrorKey && (
          <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            {translateI18n(saveErrorKey)}
          </p>
        )}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            {translateI18n("userForm.fullName")} *
          </label>
          <Input
            placeholder={translateI18n("userForm.nameExample")}
            {...register("fullName")}
            disabled={isSubmitting}
          />
          {errors.fullName && (
            <p className="text-xs text-destructive mt-1">{translateStoredError(errors.fullName.message || "userForm.fullNameRequired")}</p>
          )}
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            {translateI18n("userForm.email")} *
          </label>
          <Input
            type="email"
            placeholder="user@company.com"
            {...register("email")}
            disabled={isEditing || isSubmitting}
          />
          {errors.email && (
            <p className="text-xs text-destructive mt-1">{translateStoredError(errors.email.message || "userForm.invalidEmail")}</p>
          )}
        </div>

        {!isEditing && (
          <p className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
            {translateI18n("userForm.initialPasswordHelp")}
          </p>
        )}

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            {translateI18n("copy.role")} *
            {isSelf && (
              <span className="ml-2 text-xs text-muted-foreground font-normal lowercase">
                ({translateI18n("userPage.cannotChangeOwnRole")})
              </span>
            )}
          </label>
          <select
            {...register("role")}
            className="flex h-10 w-full rounded-lg border border-input bg-card px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={isSubmitting || isSelf}
          >
            <option value="SUPER_ADMIN">{translateI18n("role.SUPER_ADMIN")}</option>
            <option value="SALES">{translateI18n("role.SALES")}</option>
            <option value="HEAD_SA">{translateI18n("role.HEAD_SA")}</option>
            <option value="SA">{translateI18n("role.SA")}</option>
          </select>
          {errors.role && (
            <p className="text-xs text-destructive mt-1">{translateI18n("userForm.roleRequired")}</p>
          )}
        </div>

        <div className="flex items-center gap-2 pt-2">
          <input
            type="checkbox"
            id="isActive"
            disabled={isSubmitting || isSelf}
            {...register("isActive")}
            className="rounded border-border text-primary focus:ring-primary h-4 w-4 bg-background disabled:opacity-50"
          />
          <label htmlFor="isActive" className={`text-sm font-medium ${isSelf ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer'}`}>
            {translateI18n("userForm.active")}
            {isSelf && (
              <span className="ml-2 text-xs text-muted-foreground font-normal">
                ({translateI18n("userPage.cannotDeactivateSelf")})
              </span>
            )}
          </label>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
          >
            {translateI18n("common.cancel")}
          </Button>
          <Button type="submit" disabled={isSubmitting} className="gap-2">
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {translateI18n("common.saving")}
              </>
            ) : (
              translateI18n(isEditing ? "userForm.update" : "userForm.create")
            )}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
