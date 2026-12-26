import { screen } from "@testing-library/react-native";

type HostElement = ReturnType<typeof screen.getByText>;

/** Whether TalkBack is kept away from it. The testing library also goes by what only iOS understands. */
export function quiet(element: HostElement): boolean {
  for (let at: HostElement | null = element; at; at = at.parent) if (at.props.importantForAccessibility === "no-hide-descendants") return true;
  return false;
}
