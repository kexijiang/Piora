"use client";

import { useState } from "react";
import { messageImageUrl } from "@/lib/message-images";
import type { ImageContent } from "@/lib/types";
import { MessageImage, MessageImageViewer } from "../MessageImage";

export function ToolResultImages({ images }: { images: ImageContent[] }) {
  const [selected, setSelected] = useState<number | null>(null);
  if (!images.length) return null;
  return <div className="custom-message-images" data-tool-result-images>
    {images.map((block, index) => <MessageImage key={index} index={index} src={messageImageUrl(block)} onOpen={() => setSelected(index)} />)}
    {selected !== null && images[selected] && <MessageImageViewer index={selected} src={messageImageUrl(images[selected])} onClose={() => setSelected(null)} />}
  </div>;
}
