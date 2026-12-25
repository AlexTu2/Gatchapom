"use client";

import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { PREFERENCE_RANGES, savePreferences } from "@/app/actions/preferences";

interface Preferences {
  longBreakMinutes: number;
  shortBreakMinutes: number;
  volume: number;
  workMinutes: number;
}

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

  function save() {
    start(async () => {
      const result = await savePreferences(values);

      if (result.ok) {
        toast.success("Saved.");
        return;
      }

      toast.error(result.message);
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
                id={field.key}
                max={range.max}
                min={range.min}
                onChange={(event) =>
                  setValues((previous) => ({
                    ...previous,
                    [field.key]: Number(event.target.value),
                  }))
                }
                type="number"
                value={values[field.key]}
              />
              <p className="text-muted-foreground text-xs">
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
