import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CoverFlow, { DRAG_SLOP, DRAG_STEP, PRESS_MS, WHEEL_IDLE_MS, WHEEL_STEP } from './CoverFlow.jsx';

const albums = ['One', 'Two', 'Three', 'Four', 'Five'].map(title => ({ id: title, title, artist: 'Artist', cover: `${title}.jpg` }));
const onBrowse = vi.fn();
const onPick = vi.fn();
const flow = () => screen.getByRole('group', { name: 'Album covers' });
const cover = title => screen.getByAltText(`${title} — Artist`);
const title = () => document.querySelector('.album-title').textContent;
const transform = name => cover(name).closest('.cover').style.transform;

beforeEach(() => {
  vi.useFakeTimers();
  render(<CoverFlow albums={albums} position={0} onBrowse={onBrowse} onPick={onPick} />);
});
afterEach(() => vi.useRealTimers());

describe('Cover Flow gestures', () => {
  it('steps one album as soon as a scroll starts, then once per scroll step, on either axis', () => {
    fireEvent.wheel(flow(), { deltaY: 3 });
    expect(onBrowse.mock.calls).toEqual([[1]]);
    act(() => vi.advanceTimersByTime(16));
    fireEvent.wheel(flow(), { deltaY: WHEEL_STEP - 1 });
    expect(onBrowse).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(16));
    fireEvent.wheel(flow(), { deltaY: 1 });
    expect(onBrowse.mock.calls).toEqual([[1], [1]]);
    act(() => vi.advanceTimersByTime(WHEEL_IDLE_MS + 1));
    fireEvent.wheel(flow(), { deltaX: -5, deltaY: 1 });
    expect(onBrowse.mock.calls.at(-1)).toEqual([-1]);
    act(() => vi.advanceTimersByTime(16));
    fireEvent.wheel(flow(), { deltaX: -2 * WHEEL_STEP });
    expect(onBrowse.mock.calls.at(-1)).toEqual([-2]);
  });

  it('starts over when a scroll turns around, and counts line-by-line scrolling in lines', () => {
    fireEvent.wheel(flow(), { deltaY: 10 });
    act(() => vi.advanceTimersByTime(16));
    fireEvent.wheel(flow(), { deltaY: -1 });
    expect(onBrowse.mock.calls).toEqual([[1], [-1]]);
    act(() => vi.advanceTimersByTime(16));
    fireEvent.wheel(flow(), { deltaY: -WHEEL_STEP / 16, deltaMode: 1 });
    expect(onBrowse.mock.calls.at(-1)).toEqual([-1]);
  });

  it('pulls the covers along under a held drag and settles on the nearest cover when let go', () => {
    fireEvent.pointerDown(cover('One'), { button: 0, pointerId: 1, clientX: 150 });
    const resting = transform('Two');
    fireEvent.pointerMove(flow(), { pointerId: 1, clientX: 150 - DRAG_STEP * 1.6 });
    expect(flow().dataset.dragging).toBe('true');
    expect(transform('Two')).not.toBe(resting);
    expect(title()).toBe('Three');
    expect(onBrowse).not.toHaveBeenCalled();
    fireEvent.pointerUp(flow(), { pointerId: 1, clientX: 150 - DRAG_STEP * 1.6 });
    expect(onBrowse.mock.calls).toEqual([[2]]);
    expect(onPick).not.toHaveBeenCalled();
    expect(flow().dataset.dragging).toBe('false');
  });

  it('drags back through earlier albums, and a short drag settles where it began', () => {
    fireEvent.pointerDown(flow(), { button: 0, pointerId: 1, clientX: 50 });
    fireEvent.pointerMove(flow(), { pointerId: 1, clientX: 50 + DRAG_STEP });
    expect(title()).toBe('Five');
    fireEvent.pointerUp(flow(), { pointerId: 1, clientX: 50 + DRAG_STEP });
    expect(onBrowse.mock.calls).toEqual([[-1]]);
    fireEvent.pointerDown(cover('One'), { button: 0, pointerId: 2, clientX: 50 });
    fireEvent.pointerMove(flow(), { pointerId: 2, clientX: 50 + DRAG_STEP * .4 });
    fireEvent.pointerUp(flow(), { pointerId: 2, clientX: 50 + DRAG_STEP * .4 });
    expect(onBrowse).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('picks the cover a brief press lands on, even if the pointer wobbles a little', () => {
    fireEvent.pointerDown(cover('Two'), { button: 0, pointerId: 1, clientX: 140 });
    fireEvent.pointerMove(flow(), { pointerId: 1, clientX: 140 + DRAG_SLOP });
    act(() => vi.advanceTimersByTime(PRESS_MS - 1));
    fireEvent.pointerUp(flow(), { pointerId: 1, clientX: 140 + DRAG_SLOP });
    expect(onPick.mock.calls).toEqual([[1]]);
    expect(onBrowse).not.toHaveBeenCalled();
  });

  it('picks nothing for a long still hold, a press beside the covers or a secondary click', () => {
    fireEvent.pointerDown(cover('One'), { button: 0, pointerId: 1, clientX: 100 });
    act(() => vi.advanceTimersByTime(PRESS_MS));
    fireEvent.pointerUp(flow(), { pointerId: 1, clientX: 100 });
    fireEvent.pointerDown(flow(), { button: 0, pointerId: 2, clientX: 5 });
    fireEvent.pointerUp(flow(), { pointerId: 2, clientX: 5 });
    fireEvent.pointerDown(cover('One'), { button: 2, pointerId: 3, clientX: 100 });
    fireEvent.pointerUp(flow(), { pointerId: 3, clientX: 100 });
    expect(onPick).not.toHaveBeenCalled();
    expect(onBrowse).not.toHaveBeenCalled();
  });

  it('settles an interrupted drag where it was, without picking', () => {
    fireEvent.pointerDown(cover('One'), { button: 0, pointerId: 1, clientX: 150 });
    fireEvent.pointerMove(flow(), { pointerId: 1, clientX: 150 - DRAG_STEP });
    fireEvent.pointerCancel(flow(), { pointerId: 1 });
    expect(onBrowse.mock.calls).toEqual([[1]]);
    fireEvent.pointerDown(cover('One'), { button: 0, pointerId: 2, clientX: 150 });
    fireEvent.pointerMove(flow(), { pointerId: 2, clientX: 150 - DRAG_STEP });
    act(() => window.dispatchEvent(new Event('blur')));
    expect(onBrowse.mock.calls).toEqual([[1], [1]]);
    expect(flow().dataset.dragging).toBe('false');
    fireEvent.pointerUp(flow(), { pointerId: 2, clientX: 150 - DRAG_STEP });
    expect(onBrowse).toHaveBeenCalledTimes(2);
    expect(onPick).not.toHaveBeenCalled();
  });
});
