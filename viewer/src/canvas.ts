import { atom } from "jotai";

export const downloadViewAtom = atom<(() => void) | null>(null);
