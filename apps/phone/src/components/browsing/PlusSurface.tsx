import type { ComponentProps } from "react";
import { StyleSheet, View } from "react-native";
import { lookGlassTint, plusGlassTint } from "../../lib/profileLook";
import { SystemGlass, systemGlassIsNative } from "../../platform/systemGlass";
import { ChromeSurface, SurfaceInkProvider, useProfileLook, usesGlass, useTheme } from "../ui";
import { useSolidChrome } from "../ui/LookViews";

export const plusUsesSystemGlass = (systemGlass: boolean, glass: boolean, solid: boolean) => systemGlass && glass && !solid;

export function usePlusSystemGlass() {
  return plusUsesSystemGlass(systemGlassIsNative(), usesGlass(), useSolidChrome());
}

export type PlusSurfaceProps = ComponentProps<typeof ChromeSurface> & { tint?: string | null };

export function PlusSurface({ tint, ...props }: PlusSurfaceProps) {
  const theme = useTheme();
  const look = useProfileLook();
  const incognito = props.incognito ?? false;
  if (!usePlusSystemGlass()) return <ChromeSurface {...props} />;
  return (
    <View testID={props.testID} collapsable={false} style={props.style}>
      <SystemGlass testID={props.testID ? `${props.testID}SystemGlass` : undefined} style={StyleSheet.absoluteFill} interactive incognito={incognito} tint={plusGlassTint(incognito, tint, lookGlassTint(look))} shown={props.shown ?? true} shownMs={props.shownMs ?? 0} />
      <SurfaceInkProvider dark={incognito || theme.dark}>{props.children}</SurfaceInkProvider>
    </View>
  );
}
