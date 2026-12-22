<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Существующие заказы получают самовывоз без отметки о выдаче.
        Schema::table('orders', function (Blueprint $table) {
            $table->string('handover_method')->default('pickup');
            $table->string('handover_state')->nullable();
            $table->string('shipment')->nullable();
            $table->string('inbound_state')->nullable();
        });
        // Ремонт, заведённый до учёта входящей доставки, уже в работе: вещь в ателье.
        DB::table('orders')->where('service', 'repair')->update(['inbound_state' => 'received']);

        Schema::create('order_meetings', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->string('status');
            $table->string('starts_at'); // Местное время ателье, Y-m-d H:i.
            $table->text('outcome')->nullable();
            $table->string('decision')->nullable();
            $table->foreignId('outcome_by')->nullable()->constrained('employees');
            $table->timestamp('outcome_at')->nullable();
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });

        Schema::create('order_meeting_changes', function (Blueprint $table) {
            $table->id();
            $table->foreignId('meeting_id')->constrained('order_meetings');
            $table->string('from_status')->nullable();
            $table->string('to_status');
            $table->string('starts_at');
            $table->string('note')->nullable();
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });

        Schema::create('order_handover_changes', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->string('field');
            $table->string('from_value')->nullable();
            $table->string('to_value')->nullable();
            $table->foreignId('reverts_id')->nullable()->constrained('order_handover_changes');
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('order_handover_changes');
        Schema::dropIfExists('order_meeting_changes');
        Schema::dropIfExists('order_meetings');
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn(['handover_method', 'handover_state', 'shipment', 'inbound_state']);
        });
    }
};
