// Board (hardware) versions of the collar: reported on boot (4 bits), and the one each firmware is
// built for. 0 = not reported.
export const BOARD_VERSIONS = {
  1: 'Prototipo',
  2: 'v10C',
};

export const MIN_BOARD_VERSION = 1;
export const MAX_BOARD_VERSION = 15;

// A collar that never reported its board runs the prototype board (firmware before boards)
export const DEFAULT_BOARD_VERSION = 1;

export const isBoardVersion = (value) => Number.isInteger(value)
  && value >= MIN_BOARD_VERSION && value <= MAX_BOARD_VERSION;

export const boardOf = (collar) => collar.boardVersion ?? DEFAULT_BOARD_VERSION;
