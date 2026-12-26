import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api, ApiError, ServerGoneError } from "../lib/api";
import { AllowSettings } from "./AllowSettings";

const REQUEST = { hash: "a".repeat(64), asks: ["send this project's content to https://api.anthropic.com", "run the program ./whisper"], allowed: false, restart: false };

function show() {
  const props = { request: REQUEST, onAllowed: vi.fn(), onServerGone: vi.fn() };
  render(<AllowSettings {...props} />);
  return props;
}

describe("AllowSettings", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows everything the project wants, and allows exactly that", async () => {
    const allow = vi.spyOn(api, "allowSettings").mockResolvedValue({ allowed: true });
    const { onAllowed } = show();
    for (const ask of REQUEST.asks) expect(screen.getByText(ask)).toBeInTheDocument();
    expect(allow).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Allow for this project" }));
    await waitFor(() => expect(onAllowed).toHaveBeenCalledOnce());
    expect(allow).toHaveBeenCalledWith(REQUEST.hash);
  });

  it("asks to look again when the settings changed in between", async () => {
    vi.spyOn(api, "allowSettings").mockRejectedValue(new ApiError(409, "This project's settings changed in the meantime. Look at them again."));
    const { onAllowed } = show();
    fireEvent.click(screen.getByRole("button", { name: "Allow for this project" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Look at them again");
    expect(onAllowed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Allow for this project" })).toBeEnabled();
  });

  it("keeps other errors to itself, and reports a server that is gone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const allow = vi.spyOn(api, "allowSettings").mockRejectedValue(new ApiError(500, "EACCES /secret/place"));
    const { onServerGone } = show();
    fireEvent.click(screen.getByRole("button", { name: "Allow for this project" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not save your choice. Try again.");
    allow.mockRejectedValue(new ServerGoneError());
    fireEvent.click(screen.getByRole("button", { name: "Allow for this project" }));
    await waitFor(() => expect(onServerGone).toHaveBeenCalledOnce());
  });
});
