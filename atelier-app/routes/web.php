<?php

use App\HandoverController;
use App\MeetingController;
use App\OrderController;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Route;
use Inertia\Inertia;

Route::prefix('atelier')->group(function () {
    Route::get('login', fn () => Auth::check() ? redirect('/atelier') : Inertia::render('Login', ['stand' => app()->environment('staging')]))->name('login');
    Route::post('login', function (Request $request) {
        $credentials = $request->validate(['email' => 'required|email', 'password' => 'required|string']);
        if (!Auth::attempt($credentials)) {
            return back()->withErrors(['email' => 'Проверьте почту и пароль']);
        }
        $request->session()->regenerate();
        return redirect('/atelier');
    })->middleware('throttle:10,1');

    Route::middleware('auth')->group(function () {
        Route::post('logout', function (Request $request) {
            Auth::logout();
            $request->session()->invalidate();
            $request->session()->regenerateToken();
            Inertia::clearHistory();
            return redirect('/atelier/login');
        });
        Route::get('/', [OrderController::class, 'index']);
        Route::post('orders', [OrderController::class, 'store']);
        Route::post('orders/{id}/payments', [OrderController::class, 'payment'])->whereNumber('id');
        Route::post('orders/{id}/stage', [OrderController::class, 'stage'])->whereNumber('id');
        Route::post('orders/{id}/stage/undo', [OrderController::class, 'undo'])->whereNumber('id');
        Route::post('orders/{id}/meetings', [MeetingController::class, 'store'])->whereNumber('id');
        Route::post('orders/{id}/meetings/{meeting}/status', [MeetingController::class, 'status'])->whereNumber(['id', 'meeting']);
        Route::post('orders/{id}/meetings/{meeting}/outcome', [MeetingController::class, 'outcome'])->whereNumber(['id', 'meeting']);
        Route::post('orders/{id}/handover', [HandoverController::class, 'mark'])->whereNumber('id');
        Route::post('orders/{id}/handover/undo', [HandoverController::class, 'undo'])->whereNumber('id');
        Route::post('orders/{id}/handover/method', [HandoverController::class, 'method'])->whereNumber('id');
        Route::post('orders/{id}/handover/shipment', [HandoverController::class, 'shipment'])->whereNumber('id');
    });
});
