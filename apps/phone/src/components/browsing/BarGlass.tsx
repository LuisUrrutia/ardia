import { useState, type ComponentProps, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { usePreferences } from "../../state/settings/store";
import { GlassGroup, glassGroupIsNative, SystemGlass, systemGlassIsNative } from "../../platform/systemGlass";
import { barUsesSystemGlass, inkOnGlass, plusTint, type PlusTint } from "./barGlassRules";
import { ChromeSurface, floatingBarLayout, SurfaceInkProvider, useDesign, useProfileLook, useTheme } from "../ui";

export const BAR_GLASS_MERGE = 12;

export const barMergeTravel = (progress: number) => {
  "worklet";
  return Math.min(Math.max(progress, 0), 1) * (floatingBarLayout.control + floatingBarLayout.gap);
};

export function useBarSystemGlass() {
  return barUsesSystemGlass(systemGlassIsNative(), useDesign(), usePreferences((p) => p.interfaceStyle));
}

const UNTINTED: PlusTint = { glass: null, glyph: null };

export function usePlusTint(incognito: boolean): PlusTint {
  const look = useProfileLook();
  const theme = useTheme();
  const native = useBarSystemGlass();
  const enabled = usePreferences((p) => p.tintsNewTabButton);
  const tint = plusTint(enabled, look.isNeutral, look.tint, theme.dark);
  if (incognito) return UNTINTED;
  return native ? tint : { glass: tint.glass, glyph: null };
}

type BarGlassProps = Omit<ComponentProps<typeof ChromeSurface>, "children" | "glassTint"> & { tint?: string | null; children?: ReactNode };

export function BarGlass({ tint, ...props }: BarGlassProps) {
  const theme = useTheme();
  const native = useBarSystemGlass();
  const [glassDark, setGlassDark] = useState<boolean | null>(null);
  if (!native) return <ChromeSurface {...props} glassTint={tint === null ? null : undefined} />;
  const incognito = props.incognito ?? false;
  return (
    <SystemGlass
      testID={props.testID}
      collapsable={false}
      style={props.style}
      interactive={props.interactive ?? true}
      incognito={incognito}
      tint={incognito ? undefined : (tint ?? undefined)}
      shown={props.shown ?? true}
      shownMs={props.shownMs ?? 0}
      onInkChange={(event) => setGlassDark(event.nativeEvent.dark)}
    >
      <SurfaceInkProvider dark={inkOnGlass(incognito, glassDark, theme.dark)}>{props.children}</SurfaceInkProvider>
    </SystemGlass>
  );
}

export function BarGlassGroup({ incognito = false, followsPageEdge = false, style, children }: { incognito?: boolean; followsPageEdge?: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const native = useBarSystemGlass() && glassGroupIsNative();
  if (!native) return <>{children}</>;
  return (
    <GlassGroup testID="barGlassGroup" collapsable={false} spacing={BAR_GLASS_MERGE} incognito={incognito} followsPageEdge={followsPageEdge} style={style}>
      {children}
    </GlassGroup>
  );
}
