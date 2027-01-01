import { useId } from "react";
import { Switch } from "@/components/ui/switch";

/** A labelled switch for a settings form. Bordered by default; `flat` drops the border for a row inside a list. */
export function ToggleRow(props: {
	label: string;
	description: string;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	flat?: boolean;
	disabled?: boolean;
}) {
	const id = useId();
	const labelId = `${id}-label`;
	const descriptionId = `${id}-description`;
	const toggle = (
		<Switch
			checked={props.checked}
			onCheckedChange={props.onCheckedChange}
			disabled={props.disabled}
			aria-labelledby={labelId}
			aria-describedby={descriptionId}
		/>
	);

	if (props.flat) {
		return (
			<div className="flex items-center justify-between gap-4 py-4">
				<div className="min-w-0">
					<p id={labelId} className="text-sm font-medium">{props.label}</p>
					<p id={descriptionId} className="text-sm text-muted-foreground">{props.description}</p>
				</div>
				{toggle}
			</div>
		);
	}

	return (
		<div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/10 px-3 py-2">
			<div className="min-w-0">
				<p id={labelId} className="text-sm font-medium">{props.label}</p>
				<p id={descriptionId} className="text-xs text-muted-foreground">{props.description}</p>
			</div>
			{toggle}
		</div>
	);
}
