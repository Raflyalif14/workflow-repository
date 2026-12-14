import { en } from "./en";
import type { TranslationKey, TranslationParams, TranslationSchema } from "./types";

export type AppLanguage = "en" | "id";
export type { TranslationKey, TranslationParams };

export const DEFAULT_LANGUAGE: AppLanguage = "en";
export function resolveLanguagePreference(accountLanguage?: string | null, cachedLanguage?: string | null): AppLanguage {
  if (accountLanguage === "en" || accountLanguage === "id") return accountLanguage;
  if (cachedLanguage === "en" || cachedLanguage === "id") return cachedLanguage;
  return DEFAULT_LANGUAGE;
}

export function getLanguageCacheKey(userId?: string) {
  return userId ? `workflow-locale:${userId}` : "workflow-locale";
}
const dictionaries: { en: TranslationSchema; id?: TranslationSchema } = { en };
if (process.env.NODE_ENV === "test") {
  // Keep synchronous access to both dictionaries inside Node unit tests.
  dictionaries.id = (require("./id") as typeof import("./id")).id;
}

let idLoadPromise: Promise<void> | null = null;
export function isLanguageLoaded(language: AppLanguage): boolean {
  return language === "en" || Boolean(dictionaries.id);
}

export async function ensureLanguageLoaded(language: AppLanguage): Promise<void> {
  if (language !== "id" || dictionaries.id) return;
  idLoadPromise ??= import("./id").then((mod) => {
    dictionaries.id = mod.id;
  });
  await idLoadPromise;
}

const getDictionary = (language: AppLanguage): TranslationSchema => dictionaries[language] ?? dictionaries.en;
let activeLanguage: AppLanguage = DEFAULT_LANGUAGE;

export function setActiveLanguage(language: AppLanguage) { activeLanguage = language; }
export function getActiveLanguage() { return activeLanguage; }
export function getIntlLocale(language: AppLanguage = activeLanguage) { return language === "id" ? "id-ID" : "en-US"; }

export function translate(key: TranslationKey, params: TranslationParams = {}, language: AppLanguage = activeLanguage): string {
  const [domain, entry] = key.split(".") as [keyof typeof en, string];
  const dictionary = getDictionary(language) as unknown as Record<string, Record<string, string>>;
  const template = dictionary[domain]?.[entry] || (dictionaries.en as unknown as Record<string, Record<string, string>>)[domain]?.[entry] || key;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match);
}

export function isTranslationKey(value: string): value is TranslationKey {
  const [domain, entry, extra] = value.split(".");
  return !extra && Boolean(domain && entry
    && Object.prototype.hasOwnProperty.call(dictionaries.en, domain)
    && Object.prototype.hasOwnProperty.call((dictionaries.en as Record<string, Record<string, string>>)[domain], entry));
}

export function translateStoredMessage(value: string): string {
  return isTranslationKey(value) ? translate(value) : value;
}

export function translateStoredError(value: string, fallback: TranslationKey = "common.unexpectedError"): string {
  return isTranslationKey(value) ? translate(value) : translate(fallback);
}

export function formatDate(value: string | number | Date, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }, language: AppLanguage = activeLanguage) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat(getIntlLocale(language), options).format(date);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions, language: AppLanguage = activeLanguage) {
  return new Intl.NumberFormat(getIntlLocale(language), options).format(value);
}

export function translateRole(role?: string | null, language: AppLanguage = activeLanguage) {
  const key = role && role in dictionaries.en.role ? role : "UNKNOWN";
  return getDictionary(language).role[key as keyof typeof en.role];
}

export function translateProjectStatus(status?: string | null, language: AppLanguage = activeLanguage) {
  const key = status && status in dictionaries.en.projectStatus ? status : "UNKNOWN";
  return getDictionary(language).projectStatus[key as keyof typeof en.projectStatus];
}

export function translateMilestoneStatus(status?: string | null, language: AppLanguage = activeLanguage) {
  const key = status && status in dictionaries.en.milestoneStatus ? status : "UNKNOWN";
  return getDictionary(language).milestoneStatus[key as keyof typeof en.milestoneStatus];
}

export function translateApprovalStatus(status?: string | null, language: AppLanguage = activeLanguage) {
  const key = status && status in dictionaries.en.approvalStatus ? status : "UNKNOWN";
  return getDictionary(language).approvalStatus[key as keyof typeof en.approvalStatus];
}

export function translateDocumentStatus(status?: string | null, language: AppLanguage = activeLanguage) {
  const key = status && status in dictionaries.en.documentStatus ? status : "UNKNOWN";
  return getDictionary(language).documentStatus[key as keyof typeof en.documentStatus];
}

export function translateOutputStatus(status?: string | null, language: AppLanguage = activeLanguage) {
  const key = status && status in dictionaries.en.outputStatus ? status : null;
  return key ? getDictionary(language).outputStatus[key as keyof typeof en.outputStatus] : translate("common.notAvailable", {}, language);
}

/**
 * Resolves calendar event status across milestone, output document, and approval dictionaries.
 */
export function translateCalendarEventStatus(status?: string | null, language: AppLanguage = activeLanguage): string {
  const normalized = status?.trim().toUpperCase();
  const dictionary = getDictionary(language);
  if (!normalized) return dictionary.milestoneStatus.UNKNOWN;
  if (normalized === "NOT_STARTED") return dictionary.milestoneStatus.CREATED;
  if (normalized in dictionaries.en.outputStatus) {
    return dictionary.outputStatus[normalized as keyof typeof en.outputStatus];
  }
  if (normalized in dictionaries.en.milestoneStatus) {
    return dictionary.milestoneStatus[normalized as keyof typeof en.milestoneStatus];
  }
  if (normalized in dictionaries.en.approvalStatus) {
    return dictionary.approvalStatus[normalized as keyof typeof en.approvalStatus];
  }
  return dictionary.milestoneStatus.UNKNOWN;
}

export function translateOutputName(key: string, fallbackName: string, language: AppLanguage = activeLanguage): string {
  return key in dictionaries.en.outputName
    ? getDictionary(language).outputName[key as keyof typeof en.outputName]
    : fallbackName;
}
