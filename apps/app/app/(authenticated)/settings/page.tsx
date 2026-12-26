import { auth } from "@repo/auth/server";
import { withUser } from "@repo/database/scoped";
import type { Metadata } from "next";
import { requireUser } from "@/app/lib/current-user";
import { Header } from "../components/header";
import { PreferencesForm } from "./components/preferences-form";

export const metadata: Metadata = {
  title: "Settings",
  description: "Timer preferences, and nothing load-bearing.",
};

const Settings = async () => {
  const userId = await requireUser();

  if (!userId) {
    const { redirectToSignIn } = await auth();
    return redirectToSignIn();
  }

  const preferences = await withUser(userId, (tx) =>
    tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        workMinutes: true,
        shortBreakMinutes: true,
        longBreakMinutes: true,
        volume: true,
      },
    })
  );

  return (
    <>
      <Header page="Settings" pages={["Gatchapom"]} />
      <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <div className="rounded-xl bg-muted/50 p-6">
          <p className="mb-1 font-semibold text-lg">Timer</p>
          <p className="mb-6 text-muted-foreground text-sm">
            v1 kept these as JSON in an Appwrite account preference, alongside
            the balance and the collection. Here they are four columns, and the
            balance is not stored anywhere.
          </p>
          <PreferencesForm initial={preferences} />
        </div>

        <div className="rounded-xl bg-muted/50 p-6">
          <p className="mb-1 font-semibold text-lg">Profile</p>
          <p className="text-muted-foreground text-sm">
            Your name and picture come from your account — use the menu at the
            bottom of the sidebar. Changing them there updates them here the
            next time you load a page.
          </p>
        </div>
      </div>
    </>
  );
};

export default Settings;
