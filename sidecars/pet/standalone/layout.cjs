'use strict';

// Pure screen/window geometry helpers for the standalone Hagemi Electron window.
// Zero Electron dependency so all invariants can be unit-tested in plain Node.

const DEFAULT_PET_SIZE = 180;

function clamp(value, min, max) {
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

function intCoord(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < -2147483648 || rounded > 2147483647) return null;
  return rounded === 0 ? 0 : rounded;
}

function normalizePetSize(petSize) {
  const num = Number(petSize);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_PET_SIZE;
  return Math.round(clamp(num, 100, 420));
}

function marginFor(petSize) {
  const num = Number(petSize);
  const clamped = clamp(Number.isFinite(num) && num > 0 ? num : DEFAULT_PET_SIZE, 100, 420);
  return Math.round(clamped * 0.3);
}

function baseWindowSize(petSize = DEFAULT_PET_SIZE) {
  const size = normalizePetSize(petSize);
  return size + marginFor(size) * 2;
}

function displayUnion(displays = []) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  for (const display of Array.isArray(displays) ? displays : []) {
    const area = display && (display.workArea || display);
    if (!area) continue;
    const ax = Number(area.x);
    const ay = Number(area.y);
    const aw = Number(area.width);
    const ah = Number(area.height);
    if (![ax, ay, aw, ah].every(Number.isFinite) || aw <= 0 || ah <= 0) continue;
    left = Math.min(left, ax);
    top = Math.min(top, ay);
    right = Math.max(right, ax + aw);
    bottom = Math.max(bottom, ay + ah);
  }

  if (!Number.isFinite(left)) {
    const base = baseWindowSize(DEFAULT_PET_SIZE);
    return { left: 0, top: 0, right: base, bottom: base };
  }
  return {
    left: Math.round(left),
    top: Math.round(top),
    right: Math.round(right),
    bottom: Math.round(bottom),
  };
}

function clampPetToUnion(petX, petY, petSize, union) {
  const size = normalizePetSize(petSize);
  const u = union && Number.isFinite(union.left) ? union : { left: 0, top: 0, right: size, bottom: size };
  const maxX = Math.max(u.left, u.right - size);
  const maxY = Math.max(u.top, u.bottom - size);
  const x = Math.round(clamp(Number(petX), u.left, maxX));
  const y = Math.round(clamp(Number(petY), u.top, maxY));
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

function clampPetToArea(petX, petY, petSize, area) {
  const size = normalizePetSize(petSize);
  const ax = Number(area && area.x);
  const ay = Number(area && area.y);
  const aw = Number(area && area.width);
  const ah = Number(area && area.height);
  if (![ax, ay, aw, ah].every(Number.isFinite)) {
    const x = Math.round(Number(petX) || 0);
    const y = Math.round(Number(petY) || 0);
    return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
  }
  const maxX = Math.max(ax, ax + aw - size);
  const maxY = Math.max(ay, ay + ah - size);
  const x = Math.round(clamp(Number(petX), ax, maxX));
  const y = Math.round(clamp(Number(petY), ay, maxY));
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

function defaultPetPosition(primaryArea, petSize = DEFAULT_PET_SIZE) {
  const size = normalizePetSize(petSize);
  const margin = marginFor(size);
  const area = primaryArea && [primaryArea.x, primaryArea.y, primaryArea.width, primaryArea.height].every(Number.isFinite)
    ? primaryArea
    : { x: 0, y: 0, width: 1440, height: 900 };
  const rawX = Math.round(area.x + area.width - size - margin - 24);
  const rawY = Math.round(area.y + area.height - size - margin - 24);
  return clampPetToArea(rawX, rawY, size, area);
}

function petFromWindow(bounds, layout) {
  const bx = intCoord(bounds && bounds.x);
  const by = intCoord(bounds && bounds.y);
  if (bx === null || by === null) return null;
  const fallbackMargin = marginFor(DEFAULT_PET_SIZE);
  const offX = layout === undefined || layout === null ? fallbackMargin : intCoord(layout.left);
  const offY = layout === undefined || layout === null ? fallbackMargin : intCoord(layout.top);
  if (offX === null || offY === null) return null;
  return {
    x: bx + offX === 0 ? 0 : bx + offX,
    y: by + offY === 0 ? 0 : by + offY,
  };
}

function hitRectFromWindow(bounds, layout) {
  const petSize = normalizePetSize(layout && layout.petSize);
  const defaultMargin = marginFor(petSize);
  const bx = Number(bounds && bounds.x) || 0;
  const by = Number(bounds && bounds.y) || 0;
  const offX = intCoord(layout && layout.left) ?? defaultMargin;
  const offY = intCoord(layout && layout.top) ?? defaultMargin;
  const petLeft = bx + offX;
  const petTop = by + offY;
  const hitW = Math.round(petSize * 0.86);
  const hitH = Math.round(petSize * 0.96);
  const left = Math.round(petLeft + (petSize - hitW) / 2);
  const top = Math.round(petTop + (petSize - hitH) / 2);
  return {
    left: left === 0 ? 0 : left,
    top: top === 0 ? 0 : top,
    right: left + hitW,
    bottom: top + hitH,
  };
}

function computeWindowLayout({ pet, petSize = DEFAULT_PET_SIZE, area, bubble = false, hud = false, overlay = null } = {}) {
  const petX = intCoord(pet && pet.x);
  const petY = intCoord(pet && pet.y);
  if (petX === null || petY === null || !area) return null;

  const areaX = Number(area.x);
  const areaY = Number(area.y);
  const areaW = Number(area.width);
  const areaH = Number(area.height);
  if (![areaX, areaY, areaW, areaH].every(Number.isFinite) || areaW <= 0 || areaH <= 0) return null;

  const size = normalizePetSize(petSize);
  const margin = marginFor(size);
  let padLeft = margin;
  let padRight = margin;
  let padTop = margin;
  let padBottom = margin;

  const availLeft = Math.max(0, petX - areaX);
  const availRight = Math.max(0, areaX + areaW - (petX + size));
  const availTop = Math.max(0, petY - areaY);
  const availBottom = Math.max(0, areaY + areaH - (petY + size));

  if (bubble) {
    if (availTop >= 115) {
      padTop = Math.max(padTop, Math.min(180, Math.round(availTop)));
      const extraX = Math.max(margin, Math.ceil((268 - size) / 2));
      padLeft = Math.max(padLeft, extraX);
      padRight = Math.max(padRight, extraX);
    } else {
      const bubbleSide = availRight >= availLeft ? 'right' : 'left';
      const sideAvail = bubbleSide === 'right' ? availRight : availLeft;
      const sidePad = Math.max(margin, Math.min(272, Math.round(sideAvail)));
      if (bubbleSide === 'right') padRight = Math.max(padRight, sidePad);
      else padLeft = Math.max(padLeft, sidePad);
      padTop = Math.max(padTop, Math.min(115, Math.round(availTop)));
    }
  }

  if (hud) {
    if (availBottom >= 110) {
      padBottom = Math.max(padBottom, 125);
    } else {
      padTop = Math.max(padTop, Math.min(125, Math.round(availTop)));
    }
    const curWidth = size + padLeft + padRight;
    if (curWidth < 248) {
      const deficit = 248 - curWidth;
      const addLeft = Math.floor(deficit / 2);
      padLeft += addLeft;
      padRight += deficit - addLeft;
    }
  }

  const overlaySide = availLeft >= availRight ? 'left' : 'right';
  if (overlay && Number(overlay.width) > 0 && Number(overlay.height) > 0) {
    const ovW = clamp(Math.round(Number(overlay.width)), 120, 420);
    const ovH = clamp(Math.round(Number(overlay.height)), 140, Math.max(200, Math.round(areaH - 16)));
    const wantPad = ovW + 16;
    const chosenAvail = overlaySide === 'left' ? availLeft : availRight;
    const otherAvail = overlaySide === 'left' ? availRight : availLeft;
    const chosenTarget = Math.min(wantPad, Math.max(margin, Math.round(chosenAvail)));

    if (overlaySide === 'left') {
      padLeft = Math.max(padLeft, chosenTarget);
      if (padLeft < wantPad) {
        const extra = wantPad - padLeft;
        padRight = Math.max(padRight, Math.min(Math.max(margin, Math.round(otherAvail)), padRight + extra));
      }
    } else {
      padRight = Math.max(padRight, chosenTarget);
      if (padRight < wantPad) {
        const extra = wantPad - padRight;
        padLeft = Math.max(padLeft, Math.min(Math.max(margin, Math.round(otherAvail)), padLeft + extra));
      }
    }

    const needH = Math.min(ovH + 16, Math.max(size + margin * 2, Math.round(areaH - 8)));
    const minWinY = Math.round(areaY + 4);
    const maxWinY = Math.max(minWinY, Math.round(areaY + areaH - needH - 4));
    const winY = clamp(Math.round(petY + size / 2 - needH / 2), minWinY, maxWinY);
    padTop = Math.max(padTop, Math.round(petY - winY));
    padBottom = Math.max(padBottom, Math.round(winY + needH - (petY + size)));
  }

  const left = Math.round(padLeft);
  const top = Math.round(padTop);
  const rightPad = Math.round(padRight);
  const bottomPad = Math.round(padBottom);
  const x = Math.round(petX - left);
  const y = Math.round(petY - top);

  return {
    x: x === 0 ? 0 : x,
    y: y === 0 ? 0 : y,
    width: Math.round(size + left + rightPad),
    height: Math.round(size + top + bottomPad),
    left: left === 0 ? 0 : left,
    top: top === 0 ? 0 : top,
    petSize: size,
    petCenterX: left + size / 2,
    petCenterY: top + size / 2,
    overlaySide,
  };
}

module.exports = {
  DEFAULT_PET_SIZE,
  baseWindowSize,
  clampPetToArea,
  clampPetToUnion,
  computeWindowLayout,
  defaultPetPosition,
  displayUnion,
  hitRectFromWindow,
  intCoord,
  marginFor,
  petFromWindow,
};
