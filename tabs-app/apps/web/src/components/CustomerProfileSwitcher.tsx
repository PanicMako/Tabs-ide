import { Building2Icon, UserRoundIcon } from "lucide-react";

import {
  activeCustomerProfile,
  PERSONAL_PROFILE_ID,
  switchCustomerProfile,
} from "../connection/customerProfiles";
import { useCustomerProfiles } from "../state/customerProfiles";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "./ui/select";
import { toastManager } from "./ui/toast";

/** Keep the existing chrome for people who haven't set up a second workspace. */
export function CustomerProfileSwitcher({ onSwitch }: { onSwitch?: () => void }) {
  const state = useCustomerProfiles();
  if (state.profiles.length < 2 || state.damaged) return null;
  const profile = activeCustomerProfile(state);
  const Icon = profile.id === PERSONAL_PROFILE_ID ? UserRoundIcon : Building2Icon;
  return (
    <Select
      value={profile.id}
      onValueChange={(id) => {
        if (!id || id === profile.id) return;
        try {
          switchCustomerProfile(id);
          onSwitch?.();
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Could not switch profiles",
            description: error instanceof Error ? error.message : "Try again.",
          });
        }
      }}
    >
      <SelectTrigger
        size="sm"
        variant="ghost"
        aria-label={`Switch profile, currently ${profile.name}`}
        className="no-drag min-w-0 max-w-40 gap-1.5 text-xs text-muted-foreground"
      >
        <Icon className="size-3.5" aria-hidden />
        <span className="truncate @max-[36rem]/workspace-tabs:sr-only">{profile.name}</span>
      </SelectTrigger>
      <SelectPopup align="end" className="max-w-72">
        {state.profiles.map((item) => (
          <SelectItem key={item.id} value={item.id}>
            <span className="block truncate">{item.name}</span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
