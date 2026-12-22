#include "WindowProc.hpp"
#include "../../Utils/Logging/Logging.hpp"
#include "../../Features/API/API.hpp"
#include "../../Features/PluginManager/PluginManager.hpp"
#include "../../SDK/Plugins/YYTKEvent/YYTKEvent.hpp"

namespace Hooks
{
	namespace WindowProc
	{
		LRESULT __stdcall Function(HWND hwnd, unsigned int Msg, WPARAM w, LPARAM l)
		{
			// CheeseDigg: instead of exit(0) (which skipped the game's own close/save handling), the close button calls
			// game_end() on the game thread at the next frame, which runs the game's Game End events. If the game has not
			// closed 20 seconds later (frozen, no frames), it is closed the old way.
			if (Msg == WM_CLOSE)
			{
				if (InterlockedExchange(&g_CloseRequested, 1) == 0)
					CloseHandle(CreateThread(nullptr, 0, [](LPVOID) -> DWORD { Sleep(20000); ExitProcess(0); return 0; }, nullptr, 0, nullptr));
				return 0;
			}

			YYTKWindowProcEvent Event = YYTKWindowProcEvent(pfnOriginal, hwnd, Msg, w, l);
			API::PluginManager::RunHooks(&Event);

			if (Event.CalledOriginal())
				return Event.GetReturn();

			return CallWindowProc(pfnOriginal, hwnd, Msg, w, l);
		}

		// Called from the frame hooks (game thread)
		void RunPendingClose()
		{
			if (InterlockedCompareExchange(&g_CloseRequested, 2, 1) == 1)
			{
				YYRValue Ignored;
				API::CallBuiltin(Ignored, "game_end", nullptr, nullptr, {});
			}
		}

		void _SetWindowsHook()
		{
			pfnOriginal = reinterpret_cast<WNDPROC>(SetWindowLongPtr(reinterpret_cast<HWND>(API::gAPIVars.Globals.g_hwWindowHandle), GWLP_WNDPROC, reinterpret_cast<uintptr_t>(Function)));
		}
	}
}