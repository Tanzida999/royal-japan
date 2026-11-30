import { useRef, useState } from "react";
import { ScanText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OCR_HELP, readImeisFromPhoto } from "@/lib/imei-ocr";

type Props = {
  /** called once per photo with the IMEIs found (0, 1 or 2+) */
  onRead: (imeis: string[], index: number) => void | Promise<void>;
  onError?: (message: string) => void;
  multiple?: boolean;
  label?: string;
  size?: "sm" | "default";
};

/** "Read IMEI from photo": staff pick or take a photo/screenshot of the phone's IMEI screen. */
export function ImeiPhotoButton({ onRead, onError, multiple, label, size = "default" }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");

  async function handle(files: FileList | null) {
    if (!files?.length) return;
    const list = [...files];
    try {
      for (let i = 0; i < list.length; i++) {
        setBusy(list.length > 1 ? `Reading ${i + 1}/${list.length}…` : "Reading IMEI…");
        const { imeis } = await readImeisFromPhoto(list[i]!);
        if (!imeis.length) onError?.(`${list.length > 1 ? `Photo ${i + 1}: ` : ""}No IMEI could be read. ${OCR_HELP}`);
        await onRead(imeis, i);
      }
    } catch (e) {
      onError?.(e instanceof Error ? e.message : "Could not read the photo");
    } finally {
      setBusy("");
      if (input.current) input.current.value = "";
    }
  }

  return (
    <>
      <input ref={input} type="file" accept="image/*" multiple={multiple} className="hidden" aria-label="IMEI photo" onChange={(e) => void handle(e.target.files)} />
      <Button type="button" variant="outline" size={size} disabled={busy !== ""} onClick={() => input.current?.click()}>
        <ScanText /> {busy || label || "Read IMEI 1 + 2 from photo"}
      </Button>
    </>
  );
}
