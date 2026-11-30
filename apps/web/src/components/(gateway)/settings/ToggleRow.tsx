import { Switch } from "@/components/ui/switch";

/** A labelled switch for a settings form. Bordered by default; `flat` drops the border for a row inside a list. */
export function ToggleRow(props: {
	label: string;
	description: string;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	flat?: boolean;
}) {
	if (props.flat) {
		return (
			<div className="flex items-center justify-between gap-4 py-4">
				<div className="min-w-0">
					<p className="text-sm font-medium">{props.label}</p>
					<p className="text-sm text-muted-foreground">{props.description}</p>
				</div>
				<Switch checked={props.checked} onCheckedChange={props.onCheckedChange} />
			</div>
		);
	}

	return (
		<div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/10 px-3 py-2">
			<div className="min-w-0">
				<p className="text-sm font-medium">{props.label}</p>
				<p className="text-xs text-muted-foreground">{props.description}</p>
			</div>
			<Switch checked={props.checked} onCheckedChange={props.onCheckedChange} />
		</div>
	);
}
