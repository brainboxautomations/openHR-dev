import { render, screen, within } from "@testing-library/react";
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
    deletePending: false,
    deleteError: null as unknown,
  },
  push: vi.fn(),
  cloneMutate: vi.fn(),
  deleteMutate: vi.fn(),
  deleteReset: vi.fn(),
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
  useDeletePosition: () => ({
    mutate: harness.deleteMutate,
    reset: harness.deleteReset,
    isPending: harness.state.deletePending,
    isError: harness.state.deleteError !== null,
    error: harness.state.deleteError,
  }),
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
  harness.state.deletePending = false;
  harness.state.deleteError = null;
  harness.deleteMutate.mockReset();
  harness.deleteReset.mockReset();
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

describe("PositionsPage delete", () => {
  async function openDeleteDialog(user: ReturnType<typeof userEvent.setup>) {
    await openMenu(user);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    return screen.getByRole("alertdialog");
  }

  function confirmButton() {
    return within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Delete position",
    });
  }

  it.each<PositionStatus>(["draft", "open", "closed", "archived"])(
    "offers Delete on a %s position",
    async (status) => {
      const user = userEvent.setup();
      harness.state.positions = [makePosition({ status })];
      renderPage();

      await openMenu(user);

      expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    },
  );

  it("deletes an empty position after a plain confirm", async () => {
    const user = userEvent.setup();
    harness.state.positions = [makePosition({ candidateCount: 0 })];
    harness.deleteMutate.mockImplementation((_id: string, options: MutateOptions) =>
      options.onSuccess?.({ ok: true }),
    );
    renderPage();

    const dialog = await openDeleteDialog(user);
    expect(dialog).toHaveTextContent("Delete “Growth Engineer”?");
    expect(dialog).toHaveTextContent("It has no candidates.");
    expect(screen.queryByLabelText(/to confirm/)).toBeNull();

    await user.click(confirmButton());

    expect(harness.deleteMutate).toHaveBeenCalledWith("position-1", expect.anything());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByText("Deleted “Growth Engineer”.")).toBeInTheDocument();
  });

  it("names how many candidates go with a position that has them", async () => {
    const user = userEvent.setup();
    harness.state.positions = [makePosition({ candidateCount: 12 })];
    renderPage();

    const dialog = await openDeleteDialog(user);

    expect(dialog).toHaveTextContent("all 12 of its candidates");
    expect(dialog).toHaveTextContent("can't be undone");
  });

  it("holds the delete until the title is typed exactly", async () => {
    const user = userEvent.setup();
    harness.state.positions = [makePosition({ candidateCount: 3 })];
    renderPage();

    await openDeleteDialog(user);
    expect(confirmButton()).toBeDisabled();

    const field = screen.getByLabelText("Type Growth Engineer to confirm");
    await user.type(field, "growth engineer");
    expect(confirmButton()).toBeDisabled();

    await user.clear(field);
    await user.type(field, "Growth Engineer");
    expect(confirmButton()).toBeEnabled();

    await user.click(confirmButton());
    expect(harness.deleteMutate).toHaveBeenCalledWith("position-1", expect.anything());
  });

  it("starts the typed title afresh each time the dialog opens", async () => {
    const user = userEvent.setup();
    harness.state.positions = [makePosition({ candidateCount: 3 })];
    renderPage();

    await openDeleteDialog(user);
    await user.type(screen.getByLabelText("Type Growth Engineer to confirm"), "Growth Engineer");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await openDeleteDialog(user);

    expect(screen.getByLabelText("Type Growth Engineer to confirm")).toHaveValue("");
    expect(confirmButton()).toBeDisabled();
  });

  it("says why a delete failed and keeps the dialog open", async () => {
    const user = userEvent.setup();
    harness.state.positions = [makePosition({ candidateCount: 0 })];
    harness.state.deleteError = SERVER_REFUSED;
    renderPage();

    await openDeleteDialog(user);

    const alert = within(screen.getByRole("alertdialog")).getByRole("alert");
    expect(alert).toHaveTextContent("Couldn’t delete this position");
    expect(alert).toHaveTextContent("Database is down");
  });

  it("cannot be confirmed or cancelled while the delete is running", async () => {
    const user = userEvent.setup();
    harness.state.positions = [makePosition({ candidateCount: 0 })];
    harness.state.deletePending = true;
    renderPage();

    await openDeleteDialog(user);

    expect(confirmButton()).toBeDisabled();
    expect(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    ).toBeDisabled();
  });

  it("deletes nothing when cancelled", async () => {
    const user = userEvent.setup();
    renderPage();

    await openDeleteDialog(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(harness.deleteMutate).not.toHaveBeenCalled();
  });
});
