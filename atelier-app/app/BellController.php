<?php

namespace App;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** Колокольчик: открытая страница спрашивает его раз в 20 секунд, поэтому ответ лёгкий, без данных доски. */
class BellController
{
    public function show(Request $request): JsonResponse
    {
        return self::answer($request, false);
    }

    /** Список открыли: он же в ответе, прочитанным становится ровно то, что показали. */
    public function seen(Request $request): JsonResponse
    {
        return self::answer($request, true);
    }

    private static function answer(Request $request, bool $read): JsonResponse
    {
        StaffSession::background($request);
        return response()->json(Bell::view($request->user(), $read))->header('Cache-Control', 'private, no-store');
    }
}
