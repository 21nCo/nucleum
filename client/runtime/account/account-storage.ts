import { PlanType, type IUserPlan } from "@nucleum/schema/account/subscription";
import type { UserInformation } from "@nucleum/client/runtime/account/account.type";
import account from "@nucleum/client/runtime/account/account.store";
import { clientStorage } from "@nucleum/persistence/client-storage";
import { ClientStorageKey } from "@nucleum/persistence/persistence.type";
import { parse } from "@21n/shared-utils/json.utils";

/** Parses persisted account information after validating its identity. */
export function resolveStoredUserInformation(
  value: string | null
): UserInformation | undefined {
  if (!value) return undefined;
  try {
    const parsed = parse(value) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as { id?: unknown }).id !== "string" ||
      !(parsed as { id: string }).id
    ) {
      return undefined;
    }
    return parsed as UserInformation;
  } catch {
    return undefined;
  }
}

/** Parses a persisted account plan after validating its plan type. */
export function resolveStoredUserPlan(
  value: string | null
): IUserPlan | undefined {
  if (!value) return undefined;
  try {
    const parsed = parse(value) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Object.values(PlanType).includes(
        (parsed as { plan?: PlanType }).plan as PlanType
      )
    ) {
      return undefined;
    }
    return parsed as IUserPlan;
  } catch {
    return undefined;
  }
}

/**
 * Returns the region confirmed for the signed-in account, by default the one
 * loaded in this tab. The account kept in storage goes first: another tab may
 * have signed in to a different one, and a session check in a region without
 * that session clears the cookies all regions share. When the same account is
 * stored without a region, the loaded one counts. With nobody signed in or no
 * confirmed region yet, it is the region stored for all tabs.
 */
export async function resolveAccountRegion(
  loaded = account.get()?.userInfo
): Promise<string> {
  const stored =
    loaded &&
    resolveStoredUserInformation(
      await clientStorage.get(ClientStorageKey.USER_INFO)
    );
  const isSameAccount = !stored || stored.id === loaded?.id;
  return (
    stored?.region ??
    (isSameAccount ? loaded?.region : undefined) ??
    (await resolveSignInRegion())
  );
}

/**
 * Returns the region stored for all tabs, then the default. A sign-in uses it
 * also while another account is still confirmed.
 */
export async function resolveSignInRegion(): Promise<string> {
  return (await clientStorage.get(ClientStorageKey.REGION)) ?? "insouth";
}
