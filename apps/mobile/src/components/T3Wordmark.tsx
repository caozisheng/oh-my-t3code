import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 1;
  return (
    <Svg
      accessibilityLabel="OMT3"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="24 24 80 80"
    >
      <ThemedPath
        d="M34 24H48Q58 24 58 34V48Q58 58 48 58H34Q24 58 24 48V34Q24 24 34 24ZM34 33Q33 33 33 34V48Q33 49 34 49H48Q49 49 49 48V34Q49 33 48 33ZM70 58V24H79L87 38L95 24H104V58H95V41L87 54L79 41V58ZM24 70H58V79H46V104H36V79H24ZM70 70H94Q104 70 104 80V94Q104 104 94 104H70V95H93Q95 95 95 93V91H76V83H95V81Q95 79 93 79H70Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
