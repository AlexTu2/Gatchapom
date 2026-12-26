"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { savePreferences } from "@/app/actions/preferences";
import { PREFERENCE_RANGES, type Preferences } from "@/app/lib/preferences";

const FIELDS: { key: keyof Preferences; label: string; hint: string }[] = [
  {
    key: "workMinutes",
    label: "Work",
    hint: "what the Focus page suggests, not what a session runs for",
  },
  { key: "shortBreakMinutes", label: "Short break", hint: "between cycles" },
  { key: "longBreakMinutes", label: "Long break", hint: "after every fourth" },
  {
    key: "volume",
    label: "Volume",
    hint: "0 to 100, for the end-of-cycle tone",
  },
];

export function PreferencesForm({ initial }: { initial: Preferences }) {
  const [pending, start] = useTransition();
  const [values, setValues] = useState(initial);
  // Which input the server named, so the complaint appears beside the number
  // it is about. The action has always returned `field` on a range failure and
  // this form used to drop it on the floor, showing a toast that said
  // "longBreakMinutes must be…" about an input three rows up.
  const [badField, setBadField] = useState<keyof Preferences | null>(null);

  function save() {
    start(async () => {
      try {
        const result = await savePreferences(values);

        if (result.ok) {
          setBadField(null);
          toast.success("Saved.");
          return;
        }

        setBadField((result.field as keyof Preferences | undefined) ?? null);
        toast.error(result.message);
      } catch {
        toast.error("That did not reach the server. Try again.");
      }
    });
  }

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="grid gap-4 md:grid-cols-2">
        {FIELDS.map((field) => {
          const range = PREFERENCE_RANGES[field.key];

          return (
            <div className="flex flex-col gap-2" key={field.key}>
              <Label htmlFor={field.key}>{field.label}</Label>
              <Input
                aria-invalid={badField === field.key}
                id={field.key}
                max={range.max}
                min={range.min}
                onChange={(event) => {
                  setBadField(null);
                  setValues((previous) => ({
                    ...previous,
                    [field.key]: Number(event.target.value),
                  }));
                }}
                type="number"
                value={values[field.key]}
              />
              <p
                className={
                  badField === field.key
                    ? "text-destructive text-xs"
                    : "text-muted-foreground text-xs"
                }
              >
                {range.min}–{range.max} · {field.hint}
              </p>
            </div>
          );
        })}
      </div>

      <div>
        <Button disabled={pending} type="submit">
          Save
        </Button>
      </div>

      <p className="text-muted-foreground text-xs">
        None of these decide what a session earns, how long it runs, or when the
        bonus falls. v1&apos;s equivalent setting did: its long-break interval
        chose when the 50-coin bonus paid, so setting it to 1 paid the bonus
        every single session.
      </p>
    </form>
  );
}
