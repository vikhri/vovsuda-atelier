<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Существующие заказы получают пошив по готовым лекалам и первую стадию.
        Schema::table('orders', function (Blueprint $table) {
            $table->string('service')->default('pattern');
            $table->string('stage')->default('sewing');
        });

        Schema::create('order_stage_changes', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->string('from_stage')->nullable();
            $table->string('to_stage');
            $table->foreignId('reverts_id')->nullable()->constrained('order_stage_changes');
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('order_stage_changes');
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn(['service', 'stage']);
        });
    }
};
