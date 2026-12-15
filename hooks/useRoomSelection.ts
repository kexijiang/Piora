"use client";

import { useCallback, useRef, useState } from "react";
import type { CollaborationRoom } from "@/lib/room-types";

/** Only navigation can select a room. An asynchronous save or deletion may finish after we leave it. */
export function useRoomSelection() {
  const [selectedRoom, setRoom] = useState<CollaborationRoom | null>(null);
  const activeId = useRef<string | null>(null);

  const setSelectedRoom = useCallback((room: CollaborationRoom | null) => {
    // Update synchronously so completions in the same React batch see the new selection.
    activeId.current = room?.id ?? null;
    setRoom(room);
  }, []);

  const updateSelectedRoom = useCallback((room: CollaborationRoom) => {
    if (activeId.current === room.id) setRoom(room);
  }, []);

  const clearDeletedRoom = useCallback((roomId: string) => {
    if (activeId.current !== roomId) return false;
    setSelectedRoom(null);
    return true;
  }, [setSelectedRoom]);

  return { selectedRoom, setSelectedRoom, updateSelectedRoom, clearDeletedRoom };
}
