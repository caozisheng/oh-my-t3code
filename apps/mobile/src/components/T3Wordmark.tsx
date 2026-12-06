import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 94 / 22;
  return (
    <Svg
      accessibilityLabel="OMT3"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="17 53 94 22"
    >
      <ThemedPath
        d="M23 53H33Q39 53 39 59V69Q39 75 33 75H23Q17 75 17 69V59Q17 53 23 53ZM23 58Q22 58 22 59V69Q22 70 23 70H33Q34 70 34 69V59Q34 58 33 58ZM41 75V53H46L52 62L58 53H63V75H58V62L52 71L46 62V75ZM65 53H87V58H79V75H73V58H65ZM89 53H105Q111 53 111 59V69Q111 75 105 75H89V70H104Q106 70 106 68V67H93V62H106V60Q106 58 104 58H89Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
