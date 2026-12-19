import { RoomShareMessage } from "@/components/rooms-public/room-share-page";
import { ROOM_SHARE_UNAVAILABLE_MESSAGE } from "@/lib/rooms/share-public";

/** 使えないリンク(形・署名が違う・止めた・作り直した・アーカイブした物件)。どれも同じ文(見分けさせない)。 */
export default function RoomShareNotFound() {
  return <RoomShareMessage text={ROOM_SHARE_UNAVAILABLE_MESSAGE} />;
}
