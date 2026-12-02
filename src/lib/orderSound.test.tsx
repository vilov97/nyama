// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import SoundToggle from "../components/SoundToggle";
import {
  arrivals,
  playOrderSound,
  setSoundWanted,
  soundAudible,
  soundReady,
  soundSupported,
  soundWanted,
  unlockSound,
} from "./orderSound";
import { installFakeAudio, removeFakeAudio, type FakeAudio } from "./orderSound.testkit";

let audio: FakeAudio;

beforeEach(() => {
  audio = installFakeAudio();
});

afterEach(() => {
  cleanup();
  removeFakeAudio();
});

/** Lets the promises that follow a tap settle. */
const settle = () => act(async () => undefined);

describe("arrivals: telling a new order from one already there", () => {
  it("does not call what is on the screen at opening new", () => {
    const seen = { current: null as Set<string> | null };
    expect(arrivals(seen, ["a", "b"])).toBe(0);
  });

  it("counts the orders that were not there at the last look", () => {
    const seen = { current: null as Set<string> | null };
    arrivals(seen, ["a", "b"]);
    expect(arrivals(seen, ["a", "b"])).toBe(0);
    expect(arrivals(seen, ["a", "b", "c", "d"])).toBe(2);
    expect(arrivals(seen, ["b", "c", "d"])).toBe(0);
  });

  it("counts the first order to reach an empty screen", () => {
    const seen = { current: null as Set<string> | null };
    expect(arrivals(seen, [])).toBe(0);
    expect(arrivals(seen, ["a"])).toBe(1);
  });

  it("counts an order that left and came back", () => {
    const seen = { current: null as Set<string> | null };
    arrivals(seen, ["a"]);
    arrivals(seen, []);
    expect(arrivals(seen, ["a"])).toBe(1);
  });
});

describe("the order sound", () => {
  it("is three rising notes", async () => {
    await unlockSound();
    expect(playOrderSound()).toBe(true);
    expect(audio.rings()).toBe(1);
    const hz = audio.notes.map((n) => n.hz);
    expect(hz).toEqual([880, 1174.66, 1567.98]);
    const at = audio.notes.map((n) => n.at);
    expect(at[0]!).toBeLessThan(at[1]!);
    expect(at[1]!).toBeLessThan(at[2]!);
    // Short: the last note starts well inside a second.
    expect(at[2]! - at[0]!).toBeLessThan(0.5);
  });

  it("buzzes a phone as well", async () => {
    await unlockSound();
    playOrderSound();
    expect(audio.buzzes).toBe(1);
  });

  it("is on until this device is told otherwise, and remembers", () => {
    expect(soundWanted()).toBe(true);
    setSoundWanted(false);
    expect(soundWanted()).toBe(false);
    expect(window.localStorage.getItem("kwamaiko.orderSound")).toBe("off");
    setSoundWanted(true);
    expect(soundWanted()).toBe(true);
  });

  it("stays silent when it is off", async () => {
    await unlockSound();
    setSoundWanted(false);
    expect(playOrderSound()).toBe(false);
    expect(audio.rings()).toBe(0);
    expect(audio.buzzes).toBe(0);
    expect(soundAudible()).toBe(false);
  });

  it("does not ask the browser for sound before the person has tapped the page", async () => {
    audio.tapped = false;
    audio.allowed = false;
    expect(playOrderSound()).toBe(false);
    await settle();
    expect(audio.contexts).toBe(0);
    expect(audio.rings()).toBe(0);
    expect(soundAudible()).toBe(false);
  });

  it("plays a moment late when the page was tapped but sound had not started yet", async () => {
    audio.tapped = true;
    expect(soundReady()).toBe(false);
    expect(playOrderSound()).toBe(false);
    await settle();
    expect(audio.rings()).toBe(1);
    expect(soundAudible()).toBe(true);
  });

  it("stays silent, without failing, when the browser refuses", async () => {
    audio.allowed = false;
    expect(await unlockSound()).toBe(false);
    expect(playOrderSound()).toBe(false);
    await settle();
    expect(audio.rings()).toBe(0);
  });

  it("says so when the browser cannot make sound at all", () => {
    removeFakeAudio();
    expect(soundSupported()).toBe(false);
    expect(playOrderSound()).toBe(false);
  });
});

describe("SoundToggle: the on/off button", () => {
  const button = () => screen.getByRole("button");

  it("is not shown on a browser that cannot make sound", () => {
    removeFakeAudio();
    render(<SoundToggle />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says the sound is on once the page has been tapped, without playing it", async () => {
    audio.tapped = true;
    render(<SoundToggle />);
    await settle();
    expect(button().textContent).toBe("Sound on");
    expect(button().getAttribute("aria-pressed")).toBe("true");
    expect(audio.rings()).toBe(0);
  });

  it("asks for a tap after a reload, and any tap on the page will do", async () => {
    audio.tapped = false;
    render(<SoundToggle />);
    await settle();
    expect(button().textContent).toBe("Sound: tap to turn on");
    expect(audio.contexts).toBe(0);

    fireEvent.pointerUp(document.body);
    await settle();
    expect(button().textContent).toBe("Sound on");
    expect(audio.rings()).toBe(0);
  });

  it("turns on at a key press too", async () => {
    audio.tapped = false;
    render(<SoundToggle />);
    fireEvent.keyDown(document.body, { key: "Tab" });
    await settle();
    expect(button().textContent).toBe("Sound on");
  });

  it("plays the sound once when the waiting button itself is tapped", async () => {
    audio.tapped = false;
    render(<SoundToggle />);
    fireEvent.click(button());
    await settle();
    expect(button().textContent).toBe("Sound on");
    expect(audio.rings()).toBe(1);
  });

  it("turns off without a sound, and turns on with one", async () => {
    audio.tapped = true;
    render(<SoundToggle />);
    await settle();

    fireEvent.click(button());
    await settle();
    expect(button().textContent).toBe("Sound off");
    expect(button().getAttribute("aria-pressed")).toBe("false");
    expect(audio.rings()).toBe(0);
    expect(soundWanted()).toBe(false);

    fireEvent.click(button());
    await settle();
    expect(button().textContent).toBe("Sound on");
    expect(audio.rings()).toBe(1);
    expect(soundWanted()).toBe(true);
  });

  it("stays off after the page is opened again", async () => {
    setSoundWanted(false);
    audio.tapped = true;
    render(<SoundToggle />);
    await settle();
    expect(button().textContent).toBe("Sound off");
    expect(audio.contexts).toBe(0);
  });

  it("keeps two buttons on one page in step", async () => {
    audio.tapped = true;
    render(
      <>
        <SoundToggle />
        <SoundToggle onDark />
      </>
    );
    await settle();
    const [first, second] = screen.getAllByRole("button");
    fireEvent.click(first!);
    await settle();
    expect(second!.textContent).toBe("Sound off");
  });
});
