import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';

function Block({ first, count, itemHeight, boxRef, className, role, children }: {
  first: boolean; count: number; itemHeight: number; boxRef?: Ref<HTMLDivElement>; className: string; role?: string; children: () => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null), counted = useRef(count);
  counted.current = count;
  const [shown, setShown] = useState(first || typeof IntersectionObserver === 'undefined');
  const [measured, setMeasured] = useState(0);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    let visible = first;
    const observer = new IntersectionObserver(entries => {
      const near = entries.at(-1)!.isIntersecting, element = box.current!;
      if (near === visible || !near && element.contains(document.activeElement)) return;
      if (!near) setMeasured(element.offsetHeight / counted.current);
      visible = near;
      setShown(near);
    }, { rootMargin: '1200px 0px' });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [first]);
  return <div ref={boxRef} role={role}><div ref={box} className={shown ? className : undefined} style={shown ? undefined : { height: count * (measured || itemHeight) }}>{shown && children()}</div></div>;
}

export default function LongList<T>({ items, size, rowHeight, className, role, render }: {
  items: T[]; size: number; rowHeight: number; className: string; role?: string; render: (item: T) => ReactNode;
}) {
  const firstBlock = useRef<HTMLDivElement>(null);
  const [itemHeight, setItemHeight] = useState(rowHeight);
  useLayoutEffect(() => {
    const height = firstBlock.current?.offsetHeight;
    if (height) setItemHeight(height / Math.min(size, items.length));
  }, [items.length, size]);
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    <Block key={index} first={index === 0} count={Math.min(size, items.length - index * size)} itemHeight={itemHeight} boxRef={index ? undefined : firstBlock} className={className} role={role}>
      {() => items.slice(index * size, (index + 1) * size).map(render)}
    </Block>);
}
