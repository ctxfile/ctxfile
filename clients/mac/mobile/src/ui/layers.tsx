import { createContext, use, useCallback, useId, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

interface Open {
  sheets: readonly string[];
  add: (sheet: string) => () => void;
}
const Sheets = createContext<Open>({ sheets: [], add: () => () => undefined });

/** For whatever is covered. iOS and Android each have their own way to keep a screen reader out. */
export const unheard = (hidden: boolean) => ({ accessibilityElementsHidden: hidden, importantForAccessibility: hidden ? "no-hide-descendants" : "auto" }) as const;

/** A part of the app with its own sheets. Each sheet covers what is Behind it here, and the sheets opened before it. */
export function Layers({ children }: { children: ReactNode }) {
  const [sheets, setSheets] = useState<readonly string[]>([]);
  const add = useCallback((sheet: string) => {
    setSheets((old) => [...old, sheet]);
    return () => setSheets((old) => old.filter((item) => item !== sheet));
  }, []);
  const open = useMemo(() => ({ sheets, add }), [add, sheets]);
  return <Sheets value={open}>{children}</Sheets>;
}

/** What a sheet slides over. */
export function Behind({ style, covered = false, children }: { style?: StyleProp<ViewStyle>; covered?: boolean; children: ReactNode }) {
  const { sheets } = use(Sheets);
  return (
    <View style={style} pointerEvents="box-none" {...unheard(covered || sheets.length > 0)}>
      {children}
    </View>
  );
}

/** Whether another sheet has opened over this one. */
export function useCovered(): boolean {
  const sheet = useId();
  const { sheets, add } = use(Sheets);
  useLayoutEffect(() => add(sheet), [add, sheet]);
  return sheets.includes(sheet) && sheets.at(-1) !== sheet;
}
