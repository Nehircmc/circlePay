import type { CSSProperties } from 'react';

// Arka planda zıplayan kil şekiller (dekor). Ekran okuyuculardan gizli, tıklamayı engellemez.
// Konumlar kenarlarda tutulur ki içeriğin arkasında dikkat dağıtmasın.
const SHAPES: { kind: 'circle' | 'square'; color: 'mint' | 'pink' | 'blue' | 'amber'; size: number; top: string; left: string; dur: number; delay: number; rot: number }[] = [
  { kind: 'circle', color: 'pink', size: 86, top: '8%', left: '4%', dur: 4.2, delay: 0, rot: 0 },
  { kind: 'square', color: 'mint', size: 70, top: '22%', left: '90%', dur: 3.6, delay: 0.6, rot: 12 },
  { kind: 'circle', color: 'amber', size: 54, top: '48%', left: '2%', dur: 3.2, delay: 1.1, rot: 0 },
  { kind: 'square', color: 'blue', size: 96, top: '70%', left: '88%', dur: 4.8, delay: 0.3, rot: -10 },
  { kind: 'circle', color: 'mint', size: 40, top: '86%', left: '8%', dur: 3.4, delay: 1.6, rot: 0 },
  { kind: 'square', color: 'pink', size: 48, top: '4%', left: '72%', dur: 3.9, delay: 0.9, rot: 18 },
  { kind: 'circle', color: 'blue', size: 62, top: '58%', left: '94%', dur: 4.4, delay: 2, rot: 0 },
  { kind: 'square', color: 'amber', size: 58, top: '34%', left: '-1%', dur: 4.1, delay: 1.3, rot: -16 },
];

export default function ClayShapes() {
  return (
    <div className="clay-shapes" aria-hidden="true">
      {SHAPES.map((s, i) => (
        <span
          key={i}
          className={`clay-shape ${s.kind} ${s.color}`}
          style={
            {
              width: s.size,
              height: s.size,
              top: s.top,
              left: s.left,
              '--dur': `${s.dur}s`,
              '--delay': `${s.delay}s`,
              '--rot': `${s.rot}deg`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
