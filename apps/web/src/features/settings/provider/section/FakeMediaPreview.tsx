import { speechText } from "../../../../../../api/src/core/fake-provider-operations";
import { useTranslations } from "@/i18n/react";

export function FakeMediaPreview({ media, source, music }: { media: Blob; source: string; music: boolean }) {
	const t = useTranslations("SettingsUI.providerDashboard.hub.requestTest");
	const caption = music ? t("melody") : speechText;
	const track = "data:text/vtt;charset=utf-8," + encodeURIComponent("WEBVTT\n\n00:00:00.000 --> 00:00:04.000\n" + caption);
	const image = media.type === "image/webp";
	const video = media.type === "video/mp4";
	return (
		<figure className="space-y-2 rounded-lg bg-muted p-3">
			{image ? <img src={source} alt={t("sample")} className="mx-auto w-full max-w-sm rounded-md" />
				: video ? <video controls playsInline muted src={source} className="mx-auto w-full max-w-sm rounded-md" />
				: <audio controls src={source} className="w-full">
					<track kind="captions" src={track} srcLang="en" default />
				</audio>}
			{!image && !video && <p className="text-sm">{caption}</p>}
			<figcaption className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
				<span>{media.type} · {Math.ceil(media.size / 1024)} KB</span>
				<a className="font-medium text-foreground underline" href={source} download={"sample." + (image ? "webp" : video ? "mp4" : "mp3")}>
					{t("download")}
				</a>
			</figcaption>
		</figure>
	);
}
