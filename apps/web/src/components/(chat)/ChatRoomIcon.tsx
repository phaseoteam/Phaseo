import type { ComponentType } from "react";
import {
	ArrowUpDown,
	AudioLines,
	BadgeCheck,
	Binary,
	GitMerge,
	ImageIcon,
	MessageSquareText,
	Mic,
	Music2,
	Radio,
	Scale,
	ScanText,
	Subtitles,
	Video,
} from "lucide-react";
import type { ChatRoomId } from "@/lib/chat/rooms";

const CHAT_ROOM_ICONS: Record<ChatRoomId, ComponentType<{ className?: string }>> = {
	text: MessageSquareText,
	fusion: GitMerge,
	image: ImageIcon,
	video: Video,
	audio: AudioLines,
	speech: Mic,
	"speech-to-text": Subtitles,
	music: Music2,
	realtime: Radio,
	moderation: BadgeCheck,
	embeddings: Binary,
	ocr: ScanText,
	rerank: ArrowUpDown,
	decisions: Scale,
};

export function ChatRoomIcon({ roomId, className }: { roomId: ChatRoomId; className?: string }) {
	const Icon = CHAT_ROOM_ICONS[roomId];
	return <Icon className={className} />;
}
