import type { ControlProps } from "@/components/form-field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

/** A native select over a fixed set of values, shown with their labels. */
export function OptionsSelect<T extends string>({
  options,
  value,
  onChange,
  ...control
}: ControlProps & {
  options: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <NativeSelect
      {...control}
      className="w-full"
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
    >
      {(Object.entries(options) as [T, string][]).map(([option, label]) => (
        <NativeSelectOption key={option} value={option}>
          {label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
