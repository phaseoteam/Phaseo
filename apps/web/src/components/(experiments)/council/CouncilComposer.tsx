// Council prompt composer shown before a run starts.
import { useTranslations } from "@/i18n/react";
import { SendHorizontal } from "lucide-react";
import { RoomWorkingIndicator } from "@/components/(chat)/RoomWorkingIndicator";
import { RoomComposerFooter, RoomComposerSurface } from "@/components/(chat)/RoomComposer";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { CouncilPresetOption, SetState } from "./councilTypes";
import type { CouncilRunActions } from "./useCouncilRunActions";

type CouncilComposerProps = {
	prompt: string;
	setPrompt: SetState<string>;
	creatingRun: boolean;
	selectedPreset: CouncilPresetOption | null;
	createRun: CouncilRunActions["createRun"];
};

export function CouncilComposer({
	prompt,
	setPrompt,
	creatingRun,
	selectedPreset,
	createRun,
}: CouncilComposerProps) {
	const t = useTranslations("Product.experimentsCouncil");
	return (
		<RoomComposerFooter>
			<div className="mx-auto w-full max-w-3xl">
				<RoomComposerSurface className="flex items-end gap-2 p-2">
					<Textarea
						id="experiments-prompt"
						value={prompt}
						onChange={(event) => setPrompt(event.target.value)}
						onKeyDown={(event) => {
							if (event.key !== "Enter" || event.shiftKey) return;
							if ((event.nativeEvent as KeyboardEvent).isComposing) return;
							event.preventDefault();
							void createRun();
						}}
										placeholder={t("askAnything")}
						rows={1}
						className="min-h-9 flex-1 resize-none border-0 bg-transparent px-2 py-2 shadow-none focus-visible:ring-0"
					/>
					<Button
						size="icon"
						className="h-8 w-8 shrink-0 rounded-md"
						onClick={createRun}
						disabled={
							creatingRun ||
							!selectedPreset ||
							(selectedPreset.sourceModels?.length ?? 0) === 0 ||
							prompt.trim().length === 0
						}
											aria-label={creatingRun ? t("startingRunIndicator") : t("sendPromptAria")}
					>
						{creatingRun ? (
											<RoomWorkingIndicator label={t("startingFusionIndicator")} showLabel={false} />
						) : (
							<SendHorizontal className="h-4 w-4" />
						)}
					</Button>
				</RoomComposerSurface>
			</div>
		</RoomComposerFooter>
	);
}
