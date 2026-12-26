import { auth, currentUser } from "@repo/auth/server";
import { SidebarProvider } from "@repo/design-system/components/ui/sidebar";
import { showBetaFeature } from "@repo/feature-flags";
import { secure } from "@repo/security";
import type { ReactNode } from "react";
import { currentTheme } from "@/app/lib/current-theme";
import { isAdmin } from "@/app/lib/current-user";
import { env } from "@/env";
import { MusicPlayer } from "./components/music-player";
import { NotificationsProvider } from "./components/notifications-provider";
import { GlobalSidebar } from "./components/sidebar";

interface AppLayoutProperties {
  readonly children: ReactNode;
}

const AppLayout = async ({ children }: AppLayoutProperties) => {
  if (env.ARCJET_KEY) {
    await secure(["CATEGORY:PREVIEW"]);
  }

  const user = await currentUser();
  const { redirectToSignIn } = await auth();
  const betaFeature = await showBetaFeature();

  if (!user) {
    return redirectToSignIn();
  }

  // Only decides what the sidebar shows. The policies decide what may be written.
  const admin = await isAdmin();

  // The theme of the pack this user is wearing. `data-theme` is a separate
  // attribute from the light/dark class on purpose: Clerk and the notification
  // feed both read next-themes and expect exactly "light" or "dark".
  const { theme, volume } = await currentTheme();

  return (
    <NotificationsProvider userId={user.id}>
      <SidebarProvider data-theme={theme.key}>
        <GlobalSidebar isAdmin={admin}>
          {betaFeature && (
            <div className="m-4 rounded-full bg-blue-500 p-1.5 text-center text-sm text-white">
              Beta feature now available
            </div>
          )}
          {children}
        </GlobalSidebar>
        {/* Inside the layout, which does not remount on navigation, so the
            music keeps playing from one page to the next. Keyed by theme so
            switching theme stops the old one's music. */}
        {theme.music && (
          <MusicPlayer key={theme.key} music={theme.music} volume={volume} />
        )}
      </SidebarProvider>
    </NotificationsProvider>
  );
};

export default AppLayout;
