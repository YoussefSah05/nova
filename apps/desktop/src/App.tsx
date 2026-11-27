import { lazy, Suspense, useState } from "react";
import type { Profile } from "@/types";
import { ProfilePicker } from "@/features/profile/ProfilePicker";
import { FeatureBoundary, FeatureOpening } from "@/components/FeatureBoundary";

const ProfileSession = lazy(() => import("@/app/ProfileSession"));

type View = { screen: "picker" } | { screen: "home"; profile: Profile };

export default function App() {
  const [view, setView] = useState<View>({ screen: "picker" });

  if (view.screen === "home") {
    return (
      <FeatureBoundary
        key={view.profile.id}
        label="your library"
        onCancel={() => setView({ screen: "picker" })}
      >
        <Suspense
          fallback={
            <FeatureOpening label="your library" onCancel={() => setView({ screen: "picker" })} />
          }
        >
          <ProfileSession
            profile={view.profile}
            onSwitchProfile={() => setView({ screen: "picker" })}
          />
        </Suspense>
      </FeatureBoundary>
    );
  }

  return <ProfilePicker onSelect={(profile) => setView({ screen: "home", profile })} />;
}
