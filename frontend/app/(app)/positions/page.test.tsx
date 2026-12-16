import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/providers/toast-provider";
import type { PositionListItem, PositionStatus } from "@/types/api";

type MutateOptions = {
  onSuccess?: (value: unknown) => void;
  onError?: (error: unknown) => void;
};

const harness = vi.hoisted(() => ({
  state: {
    positions: [] as unknown,
    clonePending: false,
  },
  push: vi.fn(),
  cloneMutate: vi.fn(),
  setStatusMutate: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: harness.push, replace: vi.fn() }),
}));

vi.mock("@/hooks/use-positions", () => ({
  usePositions: () => ({
    data: harness.state.positions,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    isFetching: false,
  }),
  useSetPositionStatus: () => ({ mutate: harness.setStatusMutate, isPending: false }),
  useClonePosition: () => ({ mutate: harness.cloneMutate, isPending: harness.state.clonePending }),
}));

const PositionsPage = (await import("./page")).default;

const SERVER_REFUSED = { response: { status: 500, data: { error: "Database is down" } } };

function makePosition(overrides: Partial<PositionListItem> = {}): PositionListItem {
  return {
    id: "position-1",
    title: "Growth Engineer",
    slug: "growth-engineer",
    department: "Engineering",
    positionType: "Full-time",
    locations: [{ country: "United Kingdom", detail: "London" }],
    remoteFlag: false,
    status: "open",
    publishMode: "listed",
    candidateCount: 3,
    createdAt: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderPage() {
  render(
    <ToastProvider>
      <PositionsPage />
    </ToastProvider>,
  );
}

async function openMenu(user: ReturnType<typeof userEvent.setup>, title = "Growth Engineer") {
  await user.click(screen.getByRole("button", { name: `Actions for ${title}` }));
}

beforeEach(() => {
  harness.state.positions = [makePosition()];
  harness.state.clonePending = false;
  harness.push.mockReset();
  harness.cloneMutate.mockReset();
  harness.setStatusMutate.mockReset();
});

describe("PositionsPage clone", () => {
  it.each<PositionStatus>(["draft", "open", "closed", "archived"])(
    "offers Clone on a %s position",
    async (status) => {
      const user = userEvent.setup();
      harness.state.positions = [makePosition({ status })];
      renderPage();

      await openMenu(user);

      expect(screen.getByRole("button", { name: "Clone" })).toBeEnabled();
    },
  );

  it("clones the position the menu belongs to", async () => {
    const user = userEvent.setup();
    renderPage();

    await openMenu(user);
    await user.click(screen.getByRole("button", { name: "Clone" }));

    expect(harness.cloneMutate).toHaveBeenCalledWith("position-1", expect.anything());
  });

  it("opens the copy for editing and says it is a draft", async () => {
    const user = userEvent.setup();
    harness.cloneMutate.mockImplementation((_id: string, options: MutateOptions) =>
      options.onSuccess?.({ id: "position-2", title: "Growth Engineer (copy)" }),
    );
    renderPage();

    await openMenu(user);
    await user.click(screen.getByRole("button", { name: "Clone" }));

    expect(harness.push).toHaveBeenCalledWith("/positions/position-2/edit");
    expect(await screen.findByText(/Cloned as “Growth Engineer \(copy\)”/)).toBeInTheDocument();
    expect(screen.getByText(/draft until you publish it/)).toBeInTheDocument();
  });

  it("says why a clone failed and goes nowhere", async () => {
    const user = userEvent.setup();
    harness.cloneMutate.mockImplementation((_id: string, options: MutateOptions) =>
      options.onError?.(SERVER_REFUSED),
    );
    renderPage();

    await openMenu(user);
    await user.click(screen.getByRole("button", { name: "Clone" }));

    expect(await screen.findByText("Database is down")).toBeInTheDocument();
    expect(harness.push).not.toHaveBeenCalled();
  });

  it("cannot be pressed twice while a clone is in flight", async () => {
    const user = userEvent.setup();
    harness.state.clonePending = true;
    renderPage();

    await openMenu(user);

    expect(screen.getByRole("button", { name: "Cloning…" })).toBeDisabled();
  });
});
