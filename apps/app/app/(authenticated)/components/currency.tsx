import Image from "next/image";
import type { Theme } from "@/app/lib/themes";

/** The balance tile's label: the theme's name for the currency, and its icon. */
export function CurrencyLabel({ theme }: { theme: Theme }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {theme.currency.icon && (
        <Image
          alt=""
          className="object-contain"
          height={20}
          src={theme.currency.icon}
          unoptimized
          width={20}
        />
      )}
      {theme.currency.name}
    </span>
  );
}
