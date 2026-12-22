#pragma once
#include <Windows.h>

namespace Hooks
{
	namespace WindowProc
	{
		LRESULT __stdcall Function(HWND hwnd, unsigned int Msg, WPARAM w, LPARAM l);
		void _SetWindowsHook();

		inline decltype(&Function) pfnOriginal;

		// CheeseDigg: the close button asks the game to end itself (game_end) on its own thread at the next frame.
		inline volatile LONG g_CloseRequested = 0;
		void RunPendingClose();
	}
}