import { useRef, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance } from "react-native";
import Animated, { FadeIn, FadeOut, SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass } from "./Glass";
import { unheard, useCovered } from "./layers";
import { useLook } from "./look";

interface SheetProps {
  title: string;
  /** A picture before the title. */
  mark?: ReactNode;
  text?: string;
  onClose: () => void;
  /** Keeps the end in view while more is added, unless the person has scrolled away from it. */
  follow?: boolean;
  /** Stays in place under the title, above everything that scrolls. */
  fixed?: ReactNode;
  children: ReactNode;
}

/** Settings, questions and anything that went wrong. Slides up from the bottom, and a tap outside closes it. */
export function Sheet({ title, mark, text, onClose, follow, fixed, children }: SheetProps) {
  const { color, type } = useLook();
  const covered = useCovered();
  const list = useRef<ScrollViewInstance>(null);
  const atEnd = useRef(true);
  // Only once a scroll has ended, or its own scrolling would look like someone leaving the end.
  const settled = ({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }: NativeSyntheticEvent<NativeScrollEvent>) => {
    atEnd.current = contentOffset.y + layoutMeasurement.height > contentSize.height - 60;
  };
  const { height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  // Scrolls with the rest, so nothing is cut off above it.
  const foot = bottom + 18;
  const heading = (
    <View style={styles.top}>
      {mark}
      <Text style={[type.title, styles.title]} accessibilityRole="header">
        {title}
      </Text>
    </View>
  );
  return (
    <View style={[styles.cover, { paddingTop: top }]} accessibilityViewIsModal={!covered} onAccessibilityEscape={onClose} {...unheard(covered)}>
      <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(180)} style={[StyleSheet.absoluteFill, { backgroundColor: color.shade }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
      </Animated.View>
      <Animated.View entering={SlideInDown.duration(320)} exiting={SlideOutDown.duration(220)} style={styles.shrink}>
        <Glass style={[styles.sheet, styles.shrink]}>
          {fixed ? (
            <View style={styles.fixed}>
              {heading}
              {fixed}
            </View>
          ) : null}
          {/* Large text sizes can make any sheet taller than the screen. */}
          <ScrollView
            ref={list}
            // With something fixed, the list below it can change a lot. The sheet itself then keeps its size.
            style={fixed ? { height: height * 0.6 + foot } : { maxHeight: height * 0.74 + foot }}
            contentContainerStyle={[styles.content, { paddingBottom: foot }]}
            alwaysBounceVertical={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            testID="sheet"
            onScrollEndDrag={settled}
            onMomentumScrollEnd={settled}
            onContentSizeChange={() => {
              if (follow && atEnd.current) list.current?.scrollToEnd({ animated: true });
            }}
          >
            {fixed ? null : heading}
            {text ? <Text style={[type.body, styles.text]}>{text}</Text> : null}
            {children}
          </ScrollView>
        </Glass>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, justifyContent: "flex-end" },
  // Gives way when a keyboard takes part of the screen.
  shrink: { flexShrink: 1 },
  fixed: { gap: 14, paddingBottom: 14 },
  content: { gap: 14 },
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  title: { flex: 1 },
  sheet: { padding: 24, paddingBottom: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, borderTopLeftRadius: 30, borderTopRightRadius: 30 },
  text: { opacity: 0.84 },
});
