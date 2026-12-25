<?php

use App\BellController;
use App\BillingController;
use App\ClientController;
use App\ClientSession;
use App\CrmController;
use App\HandoverController;
use App\MeetingController;
use App\MessageController;
use App\NoticeController;
use App\OrderController;
use App\RequestController;
use App\StaffController;
use App\StaffSession;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Str;
use Inertia\Inertia;

Route::prefix('atelier')->group(function () {
    // Главная ателье, без входа.
    Route::get('/', fn () => Inertia::render('Landing', ['stand' => app()->environment('staging')]));

    Route::get('login', fn () => Auth::check() ? redirect('/atelier/orders') : Inertia::render('Login', ['stand' => app()->environment('staging')]))->name('login');
    Route::post('login', function (Request $request) {
        $credentials = $request->validate(['email' => 'required|email', 'password' => 'required|string']);
        $credentials['email'] = Str::lower(trim($credentials['email']));
        // Приглашённый без пароля и заблокированный не входят; ответ тот же, что при неверном пароле.
        if (!Auth::validate($credentials) || !($employee = Auth::getLastAttempted())->canSignIn()) {
            return back()->withErrors(['email' => 'Проверьте почту и пароль']);
        }
        StaffSession::start($request, $employee);
        return redirect(StaffSession::target($request));
    })->middleware('throttle:atelier-login');

    // Ссылка-приглашение и ссылка для нового пароля, без входа.
    Route::middleware('throttle:20,1')->group(function () {
        Route::get('invite/{token}', [StaffController::class, 'showLink'])->where('token', '[A-Za-z0-9]{48}');
        Route::post('invite/{token}', [StaffController::class, 'acceptLink'])->where('token', '[A-Za-z0-9]{48}');
    });

    // Публичная форма заявки, без входа.
    Route::get('zayavka', [RequestController::class, 'form']);
    Route::post('zayavka', [RequestController::class, 'store'])->middleware('throttle:atelier-request');
    Route::get('zayavka/prinyata', [RequestController::class, 'thanks']);

    // Кабинет клиентки: вход по коду из письма, свои заказы и встречи.
    Route::prefix('kabinet')->group(function () {
        Route::get('vhod', [ClientController::class, 'login']);
        Route::post('kod', [ClientController::class, 'code']);
        Route::post('vhod', [ClientController::class, 'verify']);
        Route::post('vyhod', [ClientController::class, 'logout']);
        Route::middleware(ClientSession::class)->group(function () {
            Route::get('/', [ClientController::class, 'index']);
            Route::get('orders/{id}', [ClientController::class, 'show'])->whereNumber('id');
            Route::get('orders/{id}/photo', [ClientController::class, 'photo'])->whereNumber('id');
            Route::post('orders/{id}/meetings/{meeting}', [ClientController::class, 'meeting'])->whereNumber(['id', 'meeting']);
            Route::middleware('throttle:atelier-pay')->group(function () {
                Route::post('orders/{id}/pay', [BillingController::class, 'pay'])->whereNumber('id');
                Route::post('orders/{id}/check', [BillingController::class, 'check'])->whereNumber('id');
            });
        });
    });

    Route::middleware(['auth', StaffSession::class])->group(function () {
        Route::post('logout', function (Request $request) {
            StaffSession::end($request);
            return redirect('/atelier/login');
        });
        Route::get('orders', [OrderController::class, 'index']);
        Route::get('orders/new', [OrderController::class, 'create']);
        Route::get('orders/fresh', [OrderController::class, 'fresh']);
        Route::get('bell', [BellController::class, 'show']);
        Route::post('bell/seen', [BellController::class, 'seen']);
        Route::get('orders/{id}', [OrderController::class, 'show'])->whereNumber('id');
        Route::get('requests/{id}', [OrderController::class, 'request'])->whereNumber('id');
        Route::post('orders', [OrderController::class, 'store']);
        Route::post('orders/talk', [OrderController::class, 'talk']);
        Route::post('orders/{id}/email', [OrderController::class, 'email'])->whereNumber('id');
        Route::post('orders/{id}/telegram', [OrderController::class, 'telegram'])->whereNumber('id');
        Route::post('orders/{id}/notes', [OrderController::class, 'notes'])->whereNumber('id');
        Route::get('orders/{id}/messages', [MessageController::class, 'index'])->whereNumber('id');
        Route::post('orders/{id}/messages', [MessageController::class, 'store'])->whereNumber('id');
        Route::post('orders/{id}/messages/{message}/delete', [MessageController::class, 'delete'])->whereNumber(['id', 'message']);
        Route::get('orders/{id}/messages/files/{file}', [MessageController::class, 'file'])->whereNumber(['id', 'file']);
        Route::post('orders/{id}/invoices', [BillingController::class, 'invoice'])->whereNumber('id');
        Route::post('orders/{id}/invoices/{invoice}/revoke', [BillingController::class, 'revoke'])->whereNumber(['id', 'invoice']);
        Route::post('orders/{id}/price', [BillingController::class, 'price'])->whereNumber('id');
        Route::post('orders/{id}/cancel', [BillingController::class, 'cancel'])->whereNumber('id');
        Route::post('orders/{id}/refunds', [BillingController::class, 'refund'])->whereNumber('id');
        Route::post('orders/{id}/refunds/{refund}/retry', [BillingController::class, 'retryRefund'])->whereNumber(['id', 'refund']);
        Route::post('orders/{id}/receipts/{receipt}/retry', [BillingController::class, 'retryReceipt'])->whereNumber(['id', 'receipt']);
        Route::post('orders/{id}/receipts/{receipt}/manual', [BillingController::class, 'manualReceipt'])->whereNumber(['id', 'receipt']);
        Route::post('orders/{id}/crm/retry', [CrmController::class, 'retry'])->whereNumber('id');
        Route::post('orders/{id}/crm/customer', [CrmController::class, 'customer'])->whereNumber('id');
        Route::post('notices/{id}/retry', [NoticeController::class, 'retry'])->whereNumber('id');
        Route::post('orders/{id}/stage', [OrderController::class, 'stage'])->whereNumber('id');
        Route::post('orders/{id}/meetings', [MeetingController::class, 'store'])->whereNumber('id');
        Route::post('orders/{id}/meetings/{meeting}/status', [MeetingController::class, 'status'])->whereNumber(['id', 'meeting']);
        Route::post('orders/{id}/meetings/{meeting}/outcome', [MeetingController::class, 'outcome'])->whereNumber(['id', 'meeting']);
        Route::post('orders/{id}/handover', [HandoverController::class, 'mark'])->whereNumber('id');
        Route::post('orders/{id}/handover/undo', [HandoverController::class, 'undo'])->whereNumber('id');
        Route::post('orders/{id}/handover/method', [HandoverController::class, 'method'])->whereNumber('id');
        Route::post('orders/{id}/handover/shipment', [HandoverController::class, 'shipment'])->whereNumber('id');
        Route::get('requests/{id}/files/{file}', [RequestController::class, 'file'])->whereNumber(['id', 'file']);
        Route::post('requests/{id}/status', [RequestController::class, 'status'])->whereNumber('id');
        Route::post('requests/{id}/talk', [RequestController::class, 'talk'])->whereNumber('id');
        Route::post('requests/{id}/notes', [RequestController::class, 'notes'])->whereNumber('id');
        Route::get('staff', [StaffController::class, 'index']);
        Route::post('staff', [StaffController::class, 'invite']);
        Route::post('staff/{id}/link', [StaffController::class, 'link'])->whereNumber('id');
        Route::post('staff/{id}/role', [StaffController::class, 'role'])->whereNumber('id');
        Route::post('staff/{id}/block', [StaffController::class, 'block'])->whereNumber('id');
        Route::post('staff/{id}/unblock', [StaffController::class, 'unblock'])->whereNumber('id');
    });
});
