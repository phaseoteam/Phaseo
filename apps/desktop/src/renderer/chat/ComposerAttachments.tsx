import { useContext, useEffect, useState } from "react";
import { ImageIcon, PenLine, X } from "lucide-react";
import type { Mention } from "../lib/mentions";
import { ImageViewer } from "../components/ImageViewer";
import { ImageAnnotator } from "../components/ImageAnnotator";
import { imageTypeOf } from "../lib/imageAnnotation";
import { ComposerTaskContext } from "./composerEditor";
import { useAttachmentUrl } from "./MessageAttachments";

export const isImageName = (name: string) => /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(name);
/** The draft's images, once each: chat attachments by id and a new chat's pasted files by their local id. */
export const draftImages = (mentions: readonly Mention[]) => mentions.filter((mention, index) => (mention.kind === "image" || (mention.kind === "attachment" && isImageName(mention.label))) && mentions.findIndex(other => other.ref === mention.ref) === index);

/** Where a draft image's pixels are: an object URL for a new chat's file, the stored attachment's data URL otherwise. */
function useDraftImageUrl(taskId: string | undefined, image: Mention, file: File | undefined) {
	const stored = useAttachmentUrl(file || image.kind !== "attachment" ? undefined : taskId, image.ref);
	const [local, setLocal] = useState<string>();
	useEffect(() => {
		if (!file) return;
		const value = URL.createObjectURL(file); setLocal(value);
		return () => { URL.revokeObjectURL(value); setLocal(undefined); };
	}, [file]);
	return file ? local : stored ?? undefined;
}

type Source = { src: string; mimeType: string };

function DraftImage({ image, file, onSource, onPreview, onAnnotate, onRemove }: { image: Mention; file?: File; onSource: (ref: string, source?: Source) => void; onPreview: () => void; onAnnotate?: () => void; onRemove: () => void }) {
	const src = useDraftImageUrl(useContext(ComposerTaskContext), image, file);
	useEffect(() => { onSource(image.ref, src ? { src, mimeType: file?.type || imageTypeOf(image.label, src) } : undefined); }, [src]);
	return <div data-composer-image className="group/attachment relative size-16 shrink-0 overflow-hidden rounded-md border border-border/80 bg-background">
		<button type="button" aria-label={`Preview ${image.label}`} disabled={!src} onClick={onPreview} className="flex size-full cursor-zoom-in disabled:cursor-default">
			{src ? <img src={src} alt={image.label} className="size-full object-cover" /> : <ImageIcon aria-hidden className="m-auto size-4 text-muted-foreground" />}
		</button>
		<div className="absolute top-1 right-1 flex gap-0.5">
			{onAnnotate && src && <button type="button" aria-label={`Annotate ${image.label}`} title="Annotate" onPointerDown={event => event.preventDefault()} onClick={onAnnotate}
				className="grid size-5 place-items-center rounded-md bg-background/85 text-foreground opacity-0 shadow-xs transition-opacity group-hover/attachment:opacity-100 hover:opacity-100 focus-visible:opacity-100"><PenLine className="size-3" /></button>}
			<button type="button" aria-label={`Remove ${image.label}`} title="Remove" onPointerDown={event => event.preventDefault()} onClick={onRemove}
				className="grid size-5 place-items-center rounded-md bg-background/85 text-foreground opacity-80 shadow-xs transition-opacity hover:opacity-100 group-hover/attachment:opacity-100"><X className="size-3" /></button>
		</div>
	</div>;
}

/**
 * The images in a draft, as thumbnails above the text. Each image also has its chip in the text, where it says which
 * image is meant; removing a thumbnail removes the image and its chips. With `onAnnotate`, an image can be drawn on before
 * it is sent, from its thumbnail or the expanded view; the drawn copy takes the original's place.
 */
export function ComposerAttachments({ images, files, onRemove, onAnnotate }: { images: readonly Mention[]; files?: Record<string, File>; onRemove: (ref: string) => void; onAnnotate?: (image: Mention, file: File) => Promise<boolean> }) {
	const [sources, setSources] = useState<Record<string, Source>>({});
	const [viewing, setViewing] = useState<string>();
	const [annotating, setAnnotating] = useState<string>();
	if (!images.length) return null;
	const onSource = (ref: string, source?: Source) => setSources(current => {
		if (current[ref]?.src === source?.src) return current;
		const next = { ...current }; if (source) next[ref] = source; else delete next[ref];
		return next;
	});
	const shown = images.filter(image => sources[image.ref]);
	const target = annotating ? images.find(image => image.ref === annotating) : undefined, targetSource = annotating ? sources[annotating] : undefined;
	return <div data-composer-attachments className="mb-3 flex max-w-full flex-wrap gap-2">
		{images.map(image => <DraftImage key={image.ref} image={image} file={image.kind === "image" ? files?.[image.ref] : undefined} onSource={onSource}
			onPreview={() => setViewing(image.ref)} onAnnotate={onAnnotate && (() => setAnnotating(image.ref))} onRemove={() => onRemove(image.ref)} />)}
		{viewing && shown.some(image => image.ref === viewing) && <ImageViewer images={shown.map(image => ({ src: sources[image.ref]!.src, alt: image.label }))} index={shown.findIndex(image => image.ref === viewing)} onClose={() => setViewing(undefined)}
			onAnnotate={onAnnotate && (index => { setViewing(undefined); setAnnotating(shown[index]?.ref); })} />}
		{onAnnotate && target && targetSource && <ImageAnnotator src={targetSource.src} name={target.label} mimeType={targetSource.mimeType} onCancel={() => setAnnotating(undefined)}
			onDone={async file => { const attached = await onAnnotate(target, file); if (attached) setAnnotating(undefined); return attached; }} />}
	</div>;
}
