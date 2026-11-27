import type { ManagedPolicySummary } from "@tabs/contracts";
import { Building2Icon } from "lucide-react";
import { useT } from "~/i18n/I18nProvider";
import { managedPolicySupportUrl } from "~/state/managedPolicy";

export function ManagedPolicyNotice({
  id,
  policy,
  environment = false,
}: {
  id?: string;
  policy: ManagedPolicySummary;
  environment?: boolean;
}) {
  const t = useT();
  const supportUrl = environment ? managedPolicySupportUrl(policy.supportUrl) : undefined;
  return (
    <p id={id} className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Building2Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">
        {environment
          ? t("This environment is managed by {organization}.", {
              organization: policy.organization,
            })
          : t("Managed by {organization}.", { organization: policy.organization })}
        {supportUrl ? (
          <>
            {" "}
            <a
              href={supportUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-2"
            >
              {t("Get help from {organization}", { organization: policy.organization })}
            </a>
          </>
        ) : null}
      </span>
    </p>
  );
}
