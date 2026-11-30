import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { StoryText } from "@/types/aplan";

// ── 인스타그램식 스토리 편집 화면 ──────────────────────────────────────────────
// 9:16 세로 틀 안에서
//  · 사진: 한 손가락 = 이동, 두 손가락 = 확대·축소 + 회전 (PC는 마우스 휠로 확대·축소)
//  · 글:   한 손가락 = 이동, 두 손가락 = 크기 + 회전 (글을 잡은 뒤 두 번째 손가락은 아무 데나 대도 된다)
// 올릴 때는 사진을 지금 보이는 모양 그대로 1080×1920 이미지로 굽고(bake), 글은 위치·크기·각도만 따로 저장한다.
// 글 크기는 틀 너비 대비 비율이라 보는 쪽(StoryCanvas)에서도 같은 크기로 보인다.

export const STORY_W = 1080;
export const STORY_H = 1920;
const RATIO = STORY_W / STORY_H;

export const TEXT_SIZE_MIN = 0.04;
export const TEXT_SIZE_MAX = 0.3;
const PHOTO_SCALE_MIN = 0.3;
const PHOTO_SCALE_MAX = 6;
const SNAP_DEG = 3; // 0°·90° 근처는 살짝 붙여서 똑바로 맞추기 쉽게

/** 사진 위치: x·y는 틀 가운데로부터의 이동(틀 너비 대비), scale 1 = 틀을 꽉 채우는 크기 */
export interface PhotoTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
}
export const PHOTO_RESET: PhotoTransform = { x: 0, y: 0, scale: 1, rotation: 0 };

export interface StoryEditorHandle {
  /** 지금 보이는 사진 모양 그대로 9:16 JPEG로 만든다 */
  bake: () => Promise<File>;
}

interface Props {
  src: string;
  photo: PhotoTransform;
  onPhotoChange: (p: PhotoTransform) => void;
  texts: StoryText[];
  onTextChange: (index: number, t: StoryText) => void;
  selected: number | null;
  onSelect: (index: number | null) => void;
  placeholder?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const normDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const snapDeg = (d: number) => {
  const n = normDeg(d);
  for (const target of [-180, -90, 0, 90, 180]) if (Math.abs(n - target) < SNAP_DEG) return target === -180 ? 180 : target;
  return n;
};

type Pt = { x: number; y: number };
type Target = { kind: "photo" } | { kind: "text"; index: number };
interface Gesture {
  target: Target;
  start: Map<number, Pt>;
  photo: PhotoTransform;
  text: StoryText | null;
  moved: boolean;
}

const pair = (m: Map<number, Pt>) => [...m.values()].slice(0, 2);
const centroid = (pts: Pt[]) => ({ x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length });

export const StoryEditorCanvas = forwardRef<StoryEditorHandle, Props>(function StoryEditorCanvas(
  { src, photo, onPhotoChange, texts, onTextChange, selected, onSelect, placeholder = "글 입력" },
  ref,
) {
  const areaRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  const gesture = useRef<Gesture | null>(null);
  // 최신 값을 이벤트 핸들러에서 읽기 위해
  const live = useRef({ photo, texts, selected });
  live.current = { photo, texts, selected };

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const measure = () => setArea({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 9:16 틀을 남은 공간에 꽉 맞춘다
  const fw = area.w && area.h ? Math.floor(Math.min(area.w, area.h * RATIO)) : 0;
  const fh = Math.floor(fw / RATIO);
  // scale 1일 때 사진이 틀을 덮는 크기(cover)
  const cover = natural && fw ? Math.max(fw / natural.w, fh / natural.h) : 0;

  useImperativeHandle(ref, () => ({
    bake: () =>
      new Promise<File>((resolve, reject) => {
        const img = imgRef.current;
        if (!img || !natural || !fw) return reject(new Error("사진을 불러오는 중이에요"));
        const canvas = document.createElement("canvas");
        canvas.width = STORY_W;
        canvas.height = STORY_H;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("이미지를 만들 수 없어요"));
        const k = STORY_W / fw; // 화면 픽셀 → 결과 픽셀
        const p = live.current.photo;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, STORY_W, STORY_H);
        ctx.imageSmoothingQuality = "high";
        ctx.translate(STORY_W / 2 + p.x * fw * k, STORY_H / 2 + p.y * fw * k);
        ctx.rotate((p.rotation * Math.PI) / 180);
        ctx.scale(p.scale, p.scale);
        const w = natural.w * cover * k;
        const h = natural.h * cover * k;
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
        canvas.toBlob(
          (blob) => (blob ? resolve(new File([blob], "story.jpg", { type: "image/jpeg" })) : reject(new Error("이미지를 만들 수 없어요"))),
          "image/jpeg",
          0.88,
        );
      }),
  }));

  // ── 제스처 ─────────────────────────────────────────────
  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = frameRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // 손가락 수가 바뀔 때마다 기준을 다시 잡는다 (튀지 않게)
  const rebase = (target: Target) => {
    const { photo: p, texts: ts } = live.current;
    gesture.current = {
      target,
      start: new Map(pointers.current),
      photo: { ...p },
      text: target.kind === "text" ? { ...ts[target.index] } : null,
      moved: gesture.current?.moved ?? false,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!frameRef.current) return;
    try {
      frameRef.current.setPointerCapture(e.pointerId); // 손가락이 틀 밖으로 나가도 계속 따라가게
    } catch {
      // 일부 환경에서 캡처가 안 돼도 제스처는 동작한다
    }
    pointers.current.set(e.pointerId, local(e));
    const hit = (e.target as HTMLElement).closest<HTMLElement>("[data-text-index]");
    let target: Target;
    if (pointers.current.size === 1) {
      if (hit) {
        const index = Number(hit.dataset.textIndex);
        target = { kind: "text", index };
        onSelect(index);
      } else {
        target = { kind: "photo" };
      }
      gesture.current = null;
    } else {
      // 두 번째 손가락: 첫 손가락이 잡은 대상을 그대로 조작한다
      target = gesture.current?.target ?? { kind: "photo" };
    }
    rebase(target);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || !pointers.current.has(e.pointerId) || !fw) return;
    pointers.current.set(e.pointerId, local(e));
    const before = pair(g.start);
    const now = pair(pointers.current);
    if (now.length !== before.length) return;
    const c0 = centroid(before);
    const c1 = centroid(now);
    let k = 1;
    let dDeg = 0;
    if (now.length === 2) {
      const d0 = Math.hypot(before[1].x - before[0].x, before[1].y - before[0].y) || 1;
      const d1 = Math.hypot(now[1].x - now[0].x, now[1].y - now[0].y) || 1;
      k = d1 / d0;
      dDeg = ((Math.atan2(now[1].y - now[0].y, now[1].x - now[0].x) - Math.atan2(before[1].y - before[0].y, before[1].x - before[0].x)) * 180) / Math.PI;
    }
    if (Math.abs(c1.x - c0.x) + Math.abs(c1.y - c0.y) > 3 || now.length === 2) g.moved = true;

    // 대상의 중심점을 손가락 중심 기준으로 확대·회전·이동시킨다 (손가락 아래 지점이 따라오도록)
    const transformPoint = (p: Pt): Pt => {
      const rad = (dDeg * Math.PI) / 180;
      const vx = p.x - c0.x;
      const vy = p.y - c0.y;
      return { x: c1.x + k * (vx * Math.cos(rad) - vy * Math.sin(rad)), y: c1.y + k * (vx * Math.sin(rad) + vy * Math.cos(rad)) };
    };

    if (g.target.kind === "photo") {
      const scale = clamp(g.photo.scale * k, PHOTO_SCALE_MIN, PHOTO_SCALE_MAX);
      const kk = scale / g.photo.scale; // 최소·최대에 걸렸으면 이동량도 그만큼만
      const center = { x: fw / 2 + g.photo.x * fw, y: fh / 2 + g.photo.y * fw };
      const moved = kk === k ? transformPoint(center) : { x: center.x + (c1.x - c0.x), y: center.y + (c1.y - c0.y) };
      onPhotoChange({
        x: (moved.x - fw / 2) / fw,
        y: (moved.y - fh / 2) / fw,
        scale,
        rotation: now.length === 2 ? snapDeg(g.photo.rotation + dDeg) : g.photo.rotation,
      });
    } else if (g.text) {
      const t = g.text;
      const size = clamp(t.size * k, TEXT_SIZE_MIN, TEXT_SIZE_MAX);
      const center = { x: t.x * fw, y: t.y * fh };
      const moved = size / t.size === k ? transformPoint(center) : { x: center.x + (c1.x - c0.x), y: center.y + (c1.y - c0.y) };
      onTextChange(g.target.index, {
        ...t,
        x: clamp(moved.x / fw, 0, 1),
        y: clamp(moved.y / fh, 0, 1),
        size,
        rotation: now.length === 2 ? snapDeg((t.rotation ?? 0) + dDeg) : t.rotation ?? 0,
      });
    }
  };

  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size === 0) {
      // 사진을 움직이지 않고 톡 눌렀으면 글 선택 해제
      if (g && g.target.kind === "photo" && !g.moved) onSelect(null);
      gesture.current = null;
    } else if (g) {
      rebase(g.target);
    }
  };

  // PC: 휠로 확대·축소 (글이 선택돼 있으면 글 크기)
  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const f = Math.exp(-e.deltaY * 0.0015);
    const { photo: p, texts: ts, selected: sel } = live.current;
    if (sel !== null && ts[sel]) {
      onTextChange(sel, { ...ts[sel], size: clamp(ts[sel].size * f, TEXT_SIZE_MIN, TEXT_SIZE_MAX) });
    } else {
      onPhotoChange({ ...p, scale: clamp(p.scale * f, PHOTO_SCALE_MIN, PHOTO_SCALE_MAX) });
    }
  };

  return (
    <div ref={areaRef} className="flex size-full items-center justify-center overflow-hidden">
      {fw > 0 && (
        <div
          ref={frameRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onWheel={onWheel}
          className="relative shrink-0 overflow-hidden select-none"
          style={{ width: fw, height: fh, borderRadius: 12, background: "#000", touchAction: "none" }}
        >
          <img
            ref={imgRef}
            src={src}
            alt="선택한 사진"
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })}
            className="pointer-events-none absolute max-w-none select-none"
            style={
              natural && cover
                ? {
                    left: "50%",
                    top: "50%",
                    width: natural.w * cover,
                    height: natural.h * cover,
                    transform: `translate(-50%, -50%) translate(${photo.x * fw}px, ${photo.y * fw}px) rotate(${photo.rotation}deg) scale(${photo.scale})`,
                  }
                : { opacity: 0 }
            }
          />
          {texts.map((t, i) => {
            const empty = !t.text.trim();
            return (
              <div
                key={i}
                data-text-index={i}
                className="absolute text-center font-bold break-words whitespace-pre-wrap"
                style={{
                  left: `${t.x * 100}%`,
                  top: `${t.y * 100}%`,
                  transform: `translate(-50%, -50%) rotate(${t.rotation ?? 0}deg)`,
                  maxWidth: "92%",
                  fontSize: t.size * fw,
                  lineHeight: 1.2,
                  color: t.color,
                  textShadow: "0 1px 4px rgba(0,0,0,0.55)",
                  opacity: empty ? 0.6 : 1,
                  cursor: "move",
                  outline: selected === i ? "1.5px dashed rgba(255,255,255,0.9)" : undefined,
                  outlineOffset: 4,
                }}
              >
                {empty ? placeholder : t.text}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
