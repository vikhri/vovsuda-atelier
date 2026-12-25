<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('orders', function (Blueprint $table) {
            $table->string('pay_token', 48)->nullable()->unique(); // Ссылка на оплату без входа. Меняется вместе с почтой.
        });
        // Как дано согласие: code — после входа по коду, link — по ссылке из письма. Прежние все после входа.
        Schema::table('order_terms', fn (Blueprint $table) => $table->string('via')->default('code'));
        // Куда ЮKassa вернёт клиента.
        Schema::table('payment_attempts', fn (Blueprint $table) => $table->string('back')->nullable());

        // У уже открытых счетов ссылка тоже должна быть: письмо о них могло ещё не уйти.
        $ids = DB::table('orders')->whereNotNull('email')
            ->whereIn('id', DB::table('invoices')->where('state', 'open')->select('order_id'))->pluck('id');
        foreach ($ids as $id) {
            DB::table('orders')->where('id', $id)->update(['pay_token' => Str::random(48)]);
        }
    }

    /** Ссылки из отправленных писем перестают работать, счета и оплаты остаются в кабинете. */
    public function down(): void
    {
        Schema::table('payment_attempts', fn (Blueprint $table) => $table->dropColumn('back'));
        Schema::table('order_terms', fn (Blueprint $table) => $table->dropColumn('via'));
        Schema::table('orders', fn (Blueprint $table) => $table->dropUnique(['pay_token']));
        Schema::table('orders', fn (Blueprint $table) => $table->dropColumn('pay_token'));
    }
};
