import type { Profile } from "@/types";
import { GuideProvider } from "@/features/browse/GuideViews";
import { AppShell } from "./AppShell";

/** The library's code and subscriptions are needed only after a profile is selected. */
export default function ProfileSession({
  profile,
  onSwitchProfile,
}: {
  profile: Profile;
  onSwitchProfile: () => void;
}) {
  return (
    <GuideProvider profileId={profile.id}>
      <AppShell profile={profile} onSwitchProfile={onSwitchProfile} />
    </GuideProvider>
  );
}
